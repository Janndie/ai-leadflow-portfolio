# AI LeadFlow

[![Verify](https://github.com/Janndie/ai-leadflow-portfolio/actions/workflows/verify.yml/badge.svg?branch=main)](https://github.com/Janndie/ai-leadflow-portfolio/actions/workflows/verify.yml)

**[Live demo](https://ai-leadflow-portfolio.vercel.app)** · [Sample lead](https://ai-leadflow-portfolio.vercel.app/demo/leads/LF-114) · [Automation scenarios](https://ai-leadflow-portfolio.vercel.app/demo/automation)

No sign-up or API keys. The public demo uses synthetic fixtures and simulates processing locally; it does not call live AI or provider APIs.

[Русский](README.md) · [Demo walkthrough](docs/DEMO.md) · [Architecture](docs/ARCHITECTURE.md)

AI LeadFlow helps a sales team review incoming requests. It suggests a priority, summarizes the request and drafts a reply. A manager reviews the draft and records the decision.

## Run the demo

Install Node.js **24.22.3** and run these commands from the repository root:

```sh
npm run demo:install
npm run demo
```

Open [http://127.0.0.1:5173](http://127.0.0.1:5173). Fill in the sample form, open lead **LF-114** in the demo dashboard, edit the draft and approve the request. The Automation page shows the successful path and a validation failure.

The browser uses synthetic fixtures. The demo, local builds and tests run without provider credentials. For a static build, run `npm run demo:build` and then `npm run demo:preview`.

![Demo dashboard](docs/screenshots/demo-dashboard.png)

## Integration walkthrough

A synthetic lead processed on the private test environment on December 5, 2026 received a Gemini score of 85/100. A manager edited and approved the draft in Telegram; the decision and revised text were recorded in Bitrix24.

[View the screenshot gallery (Russian)](docs/INTEGRATION_SCREENSHOTS.md) — intake, AI analysis, Telegram approval, CRM, monitoring, privacy controls and mobile layout. These screenshots document the private test environment, not the public browser simulation or an end-to-end execution of the published templates.

## Project layout

- `frontend/` contains the React, TypeScript and Vite interface.
- `backend/` contains the Fastify API, PostgreSQL migrations, worker and local tests.
- `workflows/` contains inactive n8n templates for Gemini analysis, Bitrix24 and Telegram review.

The connected staging configuration adds Supabase Auth, administrative MFA, separate database roles, durable integration receipts and a CRM synchronization queue. It requires an existing PostgreSQL baseline and separate test accounts. The connected intake accepts published synthetic fixtures.

[Deployment](docs/DEPLOYMENT.md) · [Integrations](docs/INTEGRATIONS.md) · [API](docs/API.md) · [Security policy](SECURITY.md)
