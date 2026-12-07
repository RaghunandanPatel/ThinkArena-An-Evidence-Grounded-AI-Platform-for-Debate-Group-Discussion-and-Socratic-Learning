"""Train a single three-way model using all four domain seeds and public MNLI."""
import argparse
from pathlib import Path

from datasets import Dataset, load_dataset
from transformers import (
    AutoModelForSequenceClassification, AutoTokenizer, DataCollatorWithPadding,
    Trainer, TrainingArguments, set_seed,
)

from dataset import DATA, LABELS, check, read

parser = argparse.ArgumentParser()
parser.add_argument("--base", default="microsoft/deberta-v3-base")
parser.add_argument("--output", type=Path, default=Path("ml/checkpoint"))
parser.add_argument("--public-count", type=int, default=18000)
parser.add_argument("--public-sample", type=Path, help="Use a frozen normalized public-corpus JSONL sample.")
parser.add_argument("--domain-repeat", type=int, default=6)
parser.add_argument("--learning-rate", type=float, default=2e-5)
parser.add_argument("--extra-train", type=Path, action="append", default=[],
                    help="Evidence-joined FEVER or human-labeled domain JSONL with claim/evidence/label")
parser.add_argument("--epochs", type=float, default=2)
args = parser.parse_args()
set_seed(42)
local = read(DATA / "train.jsonl") + [row for path in args.extra_train for row in read(path)]
if args.public_sample:
    public_rows = read(args.public_sample)
else:
    public = load_dataset("nyu-mll/glue", "mnli", split="train").shuffle(seed=42)
    public = public.select(range(min(len(public), args.public_count)))
    labels = {0: "true", 1: "unverifiable", 2: "false"}
    public_rows = [{"evidence": row["premise"], "claim": row["hypothesis"], "label": labels[row["label"]]} for row in public]
rows = local * args.domain_repeat + public_rows
check(rows, read(DATA / "test.jsonl"))
tokenizer = AutoTokenizer.from_pretrained(args.base)
label_to_id = {label: i for i, label in enumerate(LABELS)}
model = AutoModelForSequenceClassification.from_pretrained(
    args.base, num_labels=3, label2id=label_to_id,
    id2label={i: label for label, i in label_to_id.items()},
)
ds = Dataset.from_list([{key: row[key] for key in ("evidence", "claim", "label")} for row in rows]).shuffle(seed=42)
def tokenize(batch):
    values = tokenizer(batch["evidence"], batch["claim"], truncation=True, max_length=384)
    values["labels"] = [label_to_id[label] for label in batch["label"]]
    return values
ds = ds.map(tokenize, batched=True, remove_columns=ds.column_names)
trainer = Trainer(
    model=model, args=TrainingArguments(output_dir=str(args.output), num_train_epochs=args.epochs,
    per_device_train_batch_size=8, learning_rate=args.learning_rate, save_strategy="no", report_to="none",
    seed=42, gradient_accumulation_steps=2),
    train_dataset=ds, data_collator=DataCollatorWithPadding(tokenizer),
)
trainer.train()
trainer.save_model(str(args.output))
tokenizer.save_pretrained(str(args.output))
