"""Serve the fine-tuned ThinkArena transformer for evidence verification."""
import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from pydantic import BaseModel, Field

STATE = {}


@asynccontextmanager
async def lifespan(_app):
    import torch
    from transformers import AutoModelForSequenceClassification, AutoTokenizer

    path = Path(os.environ.get("CHECKPOINT_PATH",Path(__file__).resolve().parent / "checkpoint"))
    if not (path / "config.json").exists():
        raise RuntimeError("Missing checkpoint. Run python ml/train.py or set CHECKPOINT_PATH.")
    tokenizer = AutoTokenizer.from_pretrained(str(path), local_files_only=True)
    model = AutoModelForSequenceClassification.from_pretrained(str(path), local_files_only=True)
    if set(model.config.id2label.values()) != {"true", "false", "unverifiable"}:
        raise RuntimeError("Checkpoint requires the ThinkArena verification labels")
    device = "cuda" if torch.cuda.is_available() else "cpu"
    STATE.update(tokenizer=tokenizer, model=model.to(device).eval(), device=device, torch=torch)
    try:
        yield
    finally:
        STATE.clear()


app = FastAPI(title="ThinkArena claim verifier", lifespan=lifespan)


class Snippet(BaseModel):
    id: int
    text: str = Field(min_length=1, max_length=1500)


class Check(BaseModel):
    claim: str = Field(min_length=1, max_length=2500)
    evidence: list[Snippet] = Field(max_length=20)


@app.get("/health")
def health():
    return {"ready": bool(STATE), "model": "Fine-tuned ThinkArena transformer"}


@app.post("/verify")
def verify(check: Check):
    if not check.evidence:
        return {"verdict":"unverifiable", "confidence":0, "sourceId":None}
    inputs = STATE["tokenizer"](
        [item.text for item in check.evidence], [check.claim]*len(check.evidence),
        padding=True, truncation=True, max_length=384, return_tensors="pt")
    with STATE["torch"].inference_mode():
        values, indices = STATE["model"](**inputs.to(STATE["device"])).logits.softmax(-1).max(-1)
    candidates = [(float(p), STATE["model"].config.id2label[int(idx)], item)
                  for p, idx, item in zip(values, indices, check.evidence)]
    resolved = [row for row in candidates if row[1] != "unverifiable"]
    if not resolved or {label for p, label, _ in resolved if p >= .8} == {"true", "false"}:
        return {"verdict":"unverifiable", "confidence":0, "sourceId":None}
    confidence, verdict, source = max(resolved, key=lambda row: row[0])
    if confidence < .8:
        return {"verdict":"unverifiable", "confidence":confidence, "sourceId":None}
    return {"verdict":verdict, "confidence":confidence, "sourceId":source.id,
            "correction":source.text if verdict=="false" else "",
            "explanation":"The checkpoint classified this claim against the selected evidence excerpt."}
