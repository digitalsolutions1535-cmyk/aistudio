// BrainyBitz AI Workforce — Claude-backed reasoning endpoint
//
// Called by a GHL workflow Webhook action with { opportunity_id } (or { opportunityId }).
// Runs three Claude passes (Chief of Staff -> Performance Specialist -> QA Reviewer)
// over the live opportunity record, then writes the verdict back into GHL via the
// Opportunities API using the custom fields created for this:
//   - QA Verdict      (key: qa_verdict)      — Pass / Revise / Fail
//   - Campaign Type   (key: campaign_type)   — free text, left untouched here
//
// Required environment variables (set in Vercel project settings, never in code):
//   ANTHROPIC_API_KEY   - Claude API key
//   GHL_PRIVATE_TOKEN   - GoHighLevel Private Integration token for the Truclose
//                         sub-account, scoped (at minimum) to: Opportunities (read/write)
//   GHL_LOCATION_ID     - xZtasSO5b5G2HVd8vuXd (Truclose)
//
// This file intentionally never logs or returns the secrets above.

const GHL_BASE = "https://services.leadconnectorhq.com";
const GHL_API_VERSION = "2021-07-28";
const CLAUDE_MODEL = "claude-sonnet-5";

function ghlHeaders() {
  return {
    Authorization: `Bearer ${process.env.GHL_PRIVATE_TOKEN}`,
    Version: GHL_API_VERSION,
    "Content-Type": "application/json",
  };
}

async function getOpportunity(opportunityId) {
  const res = await fetch(`${GHL_BASE}/opportunities/${opportunityId}`, {
    headers: ghlHeaders(),
  });
  if (!res.ok) {
    throw new Error(`GHL get opportunity failed: ${res.status} ${await res.text()}`);
  }
  const body = await res.json();
  return body.opportunity;
}

async function updateOpportunity(opportunityId, customFieldUpdates) {
  const res = await fetch(`${GHL_BASE}/opportunities/${opportunityId}`, {
    method: "PUT",
    headers: ghlHeaders(),
    body: JSON.stringify({ customFields: customFieldUpdates }),
  });
  if (!res.ok) {
    throw new Error(`GHL update opportunity failed: ${res.status} ${await res.text()}`);
  }
  return res.json();
}

async function askClaude(systemPrompt, userPrompt) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: CLAUDE_MODEL,
      max_tokens: 400,
      system: systemPrompt,
      messages: [{ role: "user", content: userPrompt }],
    }),
  });
  if (!res.ok) {
    throw new Error(`Claude API failed: ${res.status} ${await res.text()}`);
  }
  const body = await res.json();
  return body.content?.[0]?.text?.trim() ?? "";
}

function daysSince(dateString) {
  if (!dateString) return null;
  const then = new Date(dateString).getTime();
  if (Number.isNaN(then)) return null;
  return Math.floor((Date.now() - then) / (1000 * 60 * 60 * 24));
}

function fieldValue(opportunity, key) {
  const match = (opportunity.customFields || []).find(
    (f) => f.key === key || f.id === key
  );
  return match ? match.fieldValueString ?? match.fieldValue ?? null : null;
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Use POST" });
    return;
  }

  const opportunityId = req.body?.opportunity_id || req.body?.opportunityId;
  if (!opportunityId) {
    res.status(400).json({ error: "Missing opportunity_id in request body" });
    return;
  }

  try {
    const opp = await getOpportunity(opportunityId);

    const summary = {
      name: opp.name,
      stage: opp.pipelineStageId,
      status: opp.status,
      daysSinceUpdate: daysSince(opp.updatedAt || opp.lastStatusChangeAt),
      leadValue: opp.monetaryValue,
      campaignType: fieldValue(opp, "campaign_type"),
      lastQaVerdict: fieldValue(opp, "qa_verdict"),
    };

    // Step 1 — Chief of Staff: decide if this record needs attention.
    const chiefOutput = await askClaude(
      `You are the Chief of Staff for BrainyBitz, a real estate marketing agency. ` +
        `You review one client's opportunity record in the Client Campaign Pipeline (stages: ` +
        `Strategy, Copy, Design, Performance, QA Reviewer). A record needs attention if it has ` +
        `sat more than 7 days with no QA Verdict, or its last QA Verdict was "Fail". If attention ` +
        `is needed, write one specific task for the Performance Specialist naming the client, the ` +
        `exact problem, and the one next action. If the client is on track, say so in one line and ` +
        `write nothing else. You never send messages or take actions — you only write this handoff ` +
        `text. Keep it under 100 words.`,
      `Opportunity record:\n${JSON.stringify(summary, null, 2)}`
    );

    // Step 2 — Performance Specialist: turn the handoff into one concrete experiment/action,
    // or pass it straight through if the Chief of Staff found nothing.
    const specialistOutput = await askClaude(
      `You are the Performance Specialist at BrainyBitz. You take the Chief of Staff's note ` +
        `below and, if it names a problem, turn it into one concrete next action with an owner ` +
        `and a measurable success criterion. If the note says the client is on track, repeat that ` +
        `verdict unchanged. Never invent real performance numbers that were not given to you. ` +
        `Keep it under 80 words.`,
      chiefOutput
    );

    // Step 3 — Quality Reviewer: independent pass/revise/fail verdict on the specialist's output.
    const reviewOutput = await askClaude(
      `You are the Quality Reviewer at BrainyBitz. Read the Performance Specialist's output below ` +
        `and give an honest verdict. Reply with exactly one line starting with "VERDICT: " followed ` +
        `by Pass, Revise, or Fail, then a second line with a one-sentence reason.`,
      specialistOutput
    );

    const verdictMatch = reviewOutput.match(/VERDICT:\s*(Pass|Revise|Fail)/i);
    const verdict = verdictMatch
      ? verdictMatch[1][0].toUpperCase() + verdictMatch[1].slice(1).toLowerCase()
      : null;

    if (verdict) {
      await updateOpportunity(opportunityId, [
        { key: "qa_verdict", field_value: verdict },
      ]);
    }

    res.status(200).json({
      opportunity_id: opportunityId,
      chief_of_staff: chiefOutput,
      performance_specialist: specialistOutput,
      quality_reviewer: reviewOutput,
      verdict_written: verdict,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
