# ThinkArena architecture

```mermaid
flowchart TD
    A["Browser · Next.js and Tailwind"] --> B["Express REST and Socket.IO"]
    A --> M["Local media analysis"]
    B --> O["Session orchestration"]
    B --> D["MongoDB or local file store"]
    O --> R["Web search API"]
    O --> L["Configurable LLM"]
    O --> V["FastAPI claim verifier"]
    O --> D
    O --> B
    V --> C["Fine-tuned checkpoint · optional"]
```

The browser transcribes and speaks via Web Speech where available. It estimates gaze, pose, expression and gestures locally with MediaPipe. Only aggregate observations accompany submitted turns. The explicit Whisper action sends an audio recording for transcription.

Express authenticates users before storing session, social or report state. Socket.IO validates the same access JWT and reads its backing refresh grant. Each user joins their private event channel. Private rooms require session ownership. A user can join an active public room; a session participant record then grants room reads and contributions. Room presence is sent to current room members, while the directory lists active sessions whose owner enabled public status.

The orchestrator stores each user contribution, starts argument retrieval/generation in parallel with sentence extraction, and streams fact-check results as they resolve. It checks against retrieved evidence via a checkpoint when configured, then attempts a web-grounded LLM verdict when needed. Results share a per-day claim cache that includes domain, model/service version, counter-source and confidence threshold. Draft checks are opt-in. Draft results stay outside reports until submitted. A GD interjection cancels unsent replies from the previous AI batch. A learning handoff stores a child session linked to the frozen parent round, and resumption reopens that exact parent with its unsent draft.

## Project files

| Path | Contents |
| --- | --- |
| app/layout.jsx and app/[[...path]]/page.jsx | Next.js root and route metadata |
| app/arena.jsx | Landing, accounts, dashboard, mode setup, rooms, directory, chat, reports, benchmark and profile |
| app/media.jsx and app/theme.css | Speech and local MediaPipe processing, theme and responsive styling |
| server/index.mjs | REST routes, session orchestration, Socket.IO and presence |
| server/auth.mjs | Bcrypt, JWT and rotating refresh grants, Google, verification and reset mail |
| server/store.mjs | Persistence and MongoDB indexes |
| server/prompts.mjs and server/agents.mjs | System prompts, retrieval, coaching policy, factual verdict and scoring |
| ml/ | Frozen fixtures, train/evaluate scripts and FastAPI |
| tests/smoke.mjs | Local integration smoke test |

## Persistence schemas

UUID strings are document identifiers. All records have a creation timestamp `at`. Public projections omit passwords, email addresses of other users, grant hashes and transcripts.

| Schema | Fields |
| --- | --- |
| User | _id, email (unique), name, avatar, passwordHash (optional), googleSub (optional), verified, publicStatus, at |
| Session | _id, userId, domain, topic, mode, side, aiEnabled, maxParticipants, forLimit, againstLimit, status, round, draftBackup, policy, publicStatus, parentId and parentStatus (handoff only), at |
| SessionParticipant | _id (session and user pair), sessionId, userId, side (debate only), at |
| Turn | _id, sessionId, role, speaker, text, round, citations, grounding, generated, at |
| Score | _id, sessionId, turnId, clarity, correctness, confidence, bodyLanguage, metrics, explanation, quotes, tips, at |
| FactCheck | _id, claimId, sessionId, turnId, claim, verdict, confidence, correction, source_url, explanation, asOf, method, disputeUrl (optional), at |
| Message | _id, pair, from, to, text, at |
| Connection | _id, pair (unique), from, to, status (pending/accepted), at |
| Token | _id (SHA-256 of token), kind, userId, expires, used, at |
| Cache | _id (SHA-256 of cache dimensions), result, at |

In-memory coordination for GD interruption and presence assumes one Node instance. MongoDB is used when configured. The local file store is designed for one process. Registration defaults to private status. Debate side and total limits count the host and each unique user who joined; returning participants keep their roster place. Public debates remain open until the host ends them, while private AI debates retain the three-round finish. GD keeps its AI personas and uses the host-inclusive participant limit. Missing observations produce null scores. Correctness uses resolved weighted evidence, a false-claim penalty and an optional reasoning penalty from the rubric; it reports no value when all claims remain unresolved.

## REST endpoints

All paths have the `/api` prefix. Non-GET endpoints take JSON except the Whisper audio route.

| Method and path | Result |
| --- | --- |
| GET /health, /benchmark, /auth/options | Integration availability, generated research results, login options |
| POST /auth/signup, /auth/login, /auth/google, /auth/refresh, /auth/logout | Create, authenticate, rotate or revoke credentials |
| POST /auth/forgot, /auth/reset, /auth/verify | Mail request and one-time token actions |
| GET, PATCH /me | Current user or profile changes |
| GET, POST /sessions | List owned sessions or create a domain-validated room |
| POST /sessions/:id/join | Join an active public session; Debate joiners choose an available side, with host included in total and side limits |
| GET /sessions/:id | Session, turns, facts, scores, live members and busy state; owners and joined participants can read |
| POST /sessions/:id/turns | Save a room contribution and schedule reply, fact checks and score |
| POST /sessions/:id/preview | Opt-in transient checks for completed draft sentences |
| PATCH /sessions/:id/privacy | Set public presence visibility |
| POST /sessions/:id/finish, /handoff, /resume | Finish, pause for Socratic practice, or resume parent |
| POST /facts/:id/dispute | Recheck against a counter-source and refresh correctness |
| GET /directory | Active public sessions with participant and side capacity |
| GET, POST /connections | View connections or send a request |
| POST /connections/:id/accept | Accept an incoming request |
| GET /chat/:id | Last 100 messages with an accepted connection |
| GET /connections/:id/sessions | Session summaries for an accepted connection |
| POST /voice | Authenticated audio transcription via Whisper |

## Socket.IO

| Direction | Event | Payload |
| --- | --- | --- |
| Client → server | session:join, session:leave | Owned room ID and acknowledgement for join |
| Client → server | chat:send | Recipient ID and text with acknowledgement |
| Server → room | turn:user, turn:reply, fact:result, score:result | Persisted user contributions, AI replies and related records |
| Server → room | fact:preview | Transient result and preview ID |
| Server → room | session:state, session:idle, session:error, session:members | Updated state, completion of background work, recoverable failure, or current people in the room |
| Server → room | session:offer | Concept and optional triggering claim ID |
| Server → user | connection:changed, chat:message | Relevant connection or chat record |
| Server → clients | directory:changed | Refresh public directory projection |

## Coaching and evaluation

The coaching policy uses missing reason, evidence and counterpoint cues as context, with a smoothed reward estimate and exploration bonus. A reflection that includes the selected cue increases that action’s estimated reward. The LLM uses the selected focus and transcript to adapt its question. The reward tracks a structural proxy and has not been validated as a learning-outcome measure.

Evaluation records the label order true, false and unverifiable. The synthetic test fixture is frozen by hash, grouped by scenario and checked for exact normalized claim and evidence overlap. Same-template leakage across splits remains possible. An independently sourced and annotated held-out test set is needed to estimate real-world performance.
