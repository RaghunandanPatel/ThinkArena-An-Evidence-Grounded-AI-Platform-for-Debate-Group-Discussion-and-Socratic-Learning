# ThinkArena

**Think. Debate. Learn.** A human-vs-AI practice platform for Economics, Finance, Football and Cricket.

## Run live ThinkArena on Windows

1. Install Node.js 22.9 or newer and extract the ZIP.
2. Open the folder that contains `package.json`. Create a `.env` file in that folder.
3. Fill in `LLM_API_KEY` and `TAVILY_API_KEY`. `LLM_BASE_URL` and `LLM_MODEL` are optional when using the defaults. `OPENAI_API_KEY` enables optional Whisper transcription. Keep credentials inside your local .env file.
4. Double-click **Run-ThinkArena.cmd**, or run `npm run setup` in the folder. This installs dependencies, builds Next.js and starts the Express backend and Socket.IO together.
5. Open [http://localhost:3000](http://localhost:3000), create an account and start a new session. Type your own topic under one of the four supported domains.

On subsequent launches run `npm start`. If you change credentials, stop the server with Ctrl+C and restart it. The dashboard shows configured providers and storage. Invalid or missing provider credentials, unavailable search and malformed AI output surface as errors. AI replies use the configured LLM with live Tavily search context.

### Connect MongoDB

If MongoDB is already running on your Windows machine, set `MONGO_URL=mongodb://127.0.0.1:27017` and `MONGO_DB=thinkarena` in .env. Generate a stable signing secret with the command below, paste its output into `JWT_SECRET`, then restart ThinkArena.

```cmd
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Local file persistence is available when MongoDB is unset. The FastAPI verifier is optional. A live search and LLM can perform fact checks without the experimental checkpoint. Camera frames stay in the browser and MediaPipe assets load online. Optional Whisper transcription sends the recording to OpenAI.

## Configuration

Use HTTPS for hosted deployments and set `APP_URL` to the exact public origin.

| Setting | Purpose |
| --- | --- |
| `PORT`, `HOST`, `APP_URL` | Listen port, bind address and canonical browser origin. Set APP_URL for SMTP, Google or HTTPS. |
| `MONGO_URL`, `MONGO_DB`, `JWT_SECRET` | Enable MongoDB and stable signing with a private secret of at least 32 characters. `docker compose up -d mongo` starts the optional local database. |
| `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | OpenAI-compatible chat-completion URL, credentials and model supporting JSON mode. |
| `TAVILY_API_KEY` | Run live web search before AI turns and for candidate factual claims. Use with a configured LLM for grounded open-topic interaction. |
| `OPENAI_API_KEY` | Enables optional Whisper transcription. Also serves as the default LLM key if LLM_API_KEY is absent. |
| `GOOGLE_CLIENT_ID` | Google Identity web client ID. Add the exact ThinkArena browser origin in Google’s client configuration. The backend verifies the ID token audience. |
| `SMTP_URL`, `MAIL_FROM` | Verification and password-reset email delivery. Local signup works without mail. Reset and verify emails need SMTP. |
| `CHECKPOINT_PATH` | Optional path to the fine-tuned transformer for the standalone Python verifier. Defaults to `ml/checkpoint`. |
| `FALSE_THRESHOLD` | Minimum false-verdict confidence. Defaults to 0.8. |
| `DEMO_DATA` | Optional alternate path for the local data file. |

Search snippets and model responses can disagree or lack the needed context. The fact checker keeps unsupported claims unverifiable and includes clickable sources for resolved claims. The Dispute action asks the search provider to locate the specified counter-source and uses the indexed excerpt if available. It does not fetch arbitrary URLs from the server. Provider failures are shown to the learner. A claim receives an unverifiable verdict when retrieved evidence cannot support a confident result.

## Five-minute demo

1. **Start a Cricket debate.** Sign up, open **New session**, choose **Debate** and **Cricket**, and set the topic to “Should cricket change the powerplay rules?” Choose a side.
2. **Trigger fact-checking.** Turn on live draft checks and type “In cricket, an over has eight balls.” Wait for the inline preview, then send the turn. Inspect the verdict and the cited evidence. The verdict depends on the live sources retrieved.
3. **Switch, learn, resume.** Click **Learn why** and **Practice with the coach**. Answer one question in your own words. Click **Summarize learning**, then **Resume original session**. The original transcript and next round remain available.
4. **Show interjection and social.** Start a GD and add a contribution. Send another while the personas are responding. Turn on Public status, then open ThinkArena in an incognito window with a second account. Find the first account in the directory, send a connection request, accept it, and exchange a message.
5. **Show the report and benchmark.** Open Score report to inspect quotes, evidence, three tips and progress by turn. Under Benchmark, explain which experiment results are available. Blank media scores indicate insufficient observations.

## Claim verification experiment

The held-out benchmark has **408 synthetic examples**, equally distributed across four domains and three labels. It measures verification on controlled claim/evidence pairs. Live web claim verification is a separate workflow.

The updated fine-tuned transformer achieved **98.77% accuracy** on the frozen benchmark, with **99.26% false-claim recall**. The original BERT-tiny checkpoint scored 66.7% accuracy and missed every false claim. The zero-shot NLI baseline scored 98.77% accuracy.

The fine-tuning script starts from DistilBERT trained on MNLI and updates its classification head on the ThinkArena training scenarios. It retains the pretrained transformer encoder and checks validation on separate training groups. The evaluation checks the frozen test hash and excludes held-out rows from training.

From the project root, install `ml/requirements.txt` in a compatible Python environment, then run:

```sh
python ml/train_nli.py --output ml/checkpoint
python ml/evaluate.py --checkpoint-only
python -m uvicorn ml.service:app --host 127.0.0.1 --port 8100
```

The in-app Benchmark page reads `ml/results/benchmark.json`. The checkpoint-only evaluation refreshes the fine-tuned model's score on the frozen set and retains the saved zero-shot NLI and untrained-head baseline results. To rerun the original baselines too, use `python ml/evaluate.py --base prajjwal1/bert-tiny --nli typeform/distilbert-base-uncased-mnli --skip-llm`. The optional hosted LLM baseline uses environment variables exported in the evaluator's terminal.

## Verification and architecture

After building, run `npm test` for isolated local HTTP and Socket.IO checks. Run `python ml/dataset.py` to check the held-out hash, labels and train/test overlap.

See [Architecture, schemas, API and Socket.IO events](docs/architecture.md). The four agent prompts and their orchestration live in `server/prompts.mjs` and `server/agents.mjs`.
