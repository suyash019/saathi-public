# Saathi

Saathi is an AI assistant for parents of disabled children. It helps families plan the day and coordinate care with people they trust.

[![Watch the two-minute demo in your browser](media/watch-demo.svg)](https://suyash019.github.io/saathi-public/)

[Read the captions](web/src/pages/saathi-demo.vtt) · [Run the demo](#run-the-demo)

When plans change, Saathi recommends activities that fit the child’s needs, preferences, and timetable, drawing on medical records, school notes, and family updates. It explains why each option fits so a caregiver can decide what to do next. Parents choose what each caregiver can see and which changes they can make.

![The parent’s Today screen shows Timmy’s afternoon schedule, a time-sensitive pharmacy call and the Ask Saathi conversation box.](docs/images/parent-today.png)

## One afternoon with Saathi

Ruth usually takes Timmy to the park at five. Today she cancels while Timmy’s mum, Michelle, is at work. Grandma has the family’s notes, the afternoon schedule and a child who can tell her what he wants if she asks the right way.

| Try this as Grandma | What to look for |
| --- | --- |
| “Ruth cancelled. What do we do?” | Compare activities against the afternoon’s fixed times. Timmy can point to picture choices, and Grandma can review the change. |
| “How does Timmy say yes?” | Read the communication cue and open the family record it came from. |
| “Where are the crayons?” | Saathi finds a detail in the *Drawing together* note and cites the page. |

Switch to **Parent** using the Saathi logo. Under **Family**, turn off **Manage routine activities during visits** for Grandma. The next activity she suggests waits for Michelle’s approval. Both adults can see the shared plan, while each keeps a separate conversation.

[See Grandma’s answer about the crayons](docs/images/ask-saathi.png)

## Run the demo

Use Node.js 24 and npm. From the repository root, run these commands on macOS, Windows or Linux.

```sh
npm ci
npm --prefix web ci
npm run demo
```

Open the loopback URL printed in the terminal and choose **Parent** or **Carer**. The visit starts at 4:05 PM on a fictional Thursday. The launcher creates a temporary database and runs the assistant in model-free mode. No account, API key or patient records are needed. Press Ctrl+C to stop the server. After the first build, `npm run visit` starts another visit.

**Use fictional records only.** Saathi is a prototype for exploring care coordination. It has not been clinically validated. [Privacy and demo scope](docs/privacy.md)

## How a question becomes an answer

1. **Find the evidence.** The ingestion pipeline stores document pages and checks extracted quotations against their source text. Structured records, full-text search and vector retrieval give the assistant several ways to find a relevant passage. [Document ingestion](docs/architecture/ingestion.md)
2. **Check the request.** The server handles safety checks and permissions. An optional language model can select tools for open-ended questions. The local demo uses deterministic lookups and decisions that a reader can reproduce. [Assistant implementation](server/assistant) · [Tool inventory](docs/architecture/tools.md)
3. **Review the change.** The scheduler checks timing constraints and conflicts. The server applies the caregiver’s saved permissions to decide whether an activity change can go through or needs parent approval. [Scheduling design](docs/scheduling-architecture.md) · [Family tools](server/tools/family.js)

The web app uses React and TypeScript. A Fastify server owns authorization, document ingestion and scheduling. SQLite stores the care record and audit trail. The synthetic documents and their expected extractions ship together so contributors can exercise the full handover locally. [Family fixture](fixtures/test-cases/family_handover) · [Configuration](.env.example)

## Verify a change

The calendar replay compares the database before and after each proposed change. It checks that previewing a draft leaves the original schedule intact, rejecting it preserves the plan, and approving it changes only the intended activity.

```sh
npm test                        # server tests with model doubles and fictional records
npm run typecheck               # TypeScript
npm run build:demo              # production assets and offline app shell
node scripts/evals/today.js     # ten calendar requests, including approval and rejection
node scripts/check-family-notes.js
```

The browser checks cover a carer’s questions, quoted sources, role switching and approval. After building the demo and installing Python Playwright with its Chromium and WebKit browsers, run the two scripts below.

```sh
python3 tests/family/ask_demo.py
python3 tests/family/linked_visits.py
```

## Team

MIT students Suyash Patidar, Kristian Nordby, Varun Ram Narayan, and Zac Baylis built Saathi for a hackathon.
