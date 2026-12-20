# BrainyBitz AI Workforce — reasoning endpoint

Replaces GoHighLevel's paid "AI Agent" workflow nodes with a free Webhook
action that calls this endpoint, which runs the same three-role reasoning
(Chief of Staff → Performance Specialist → Quality Reviewer) through the
Claude API, then writes the QA verdict back into the opportunity record.

## Deploy (Vercel)

1. Push this repo to GitHub, then import it into Vercel as a new project
   (framework preset: "Other" — it's a single serverless function under `api/`).
2. In the Vercel project's Settings → Environment Variables, add:
   - `ANTHROPIC_API_KEY` — your Claude API key
   - `GHL_PRIVATE_TOKEN` — a GoHighLevel Private Integration token for the
     Truclose sub-account, scoped to Opportunities (read + write)
   - `GHL_LOCATION_ID` — `xZtasSO5b5G2HVd8vuXd`
3. Redeploy. The endpoint will be live at
   `https://<your-project>.vercel.app/api/brainybitz-ai-workforce`.

## Wire it into GHL

In the "BrainyBitz AI Workforce — TEST ONLY — Do Not Publish" workflow, open
the Webhook action (currently named "AI Workforce — Claude Reasoning (pending
endpoint)") and replace its placeholder URL with the deployed one above. Set
the workflow's trigger to fire with the opportunity's ID in the payload as
`opportunity_id`.

## What it does

`POST { "opportunity_id": "<id>" }` →

1. Reads the opportunity's name, stage, days since update, lead value, and
   the `Campaign Type` / `QA Verdict` custom fields.
2. Chief of Staff pass: decides if the record needs attention and, if so,
   writes one task for the Performance Specialist.
3. Performance Specialist pass: turns that into one concrete, measurable
   action (or passes through an "on track" verdict unchanged).
4. Quality Reviewer pass: gives an independent Pass / Revise / Fail verdict.
5. Writes that verdict back to the opportunity's `QA Verdict` field.

No step sends a message to a client or posts anything publicly — it only
reasons and updates an internal field.
