"""Fine-tune an entailment transformer on ThinkArena training scenarios."""
import argparse
import json
import os
from pathlib import Path

import torch
from sklearn.model_selection import GroupShuffleSplit
from transformers import AutoModelForSequenceClassification, AutoTokenizer, set_seed

from dataset import DATA, LABELS, read

BASE = "typeform/distilbert-base-uncased-mnli"
BASE_REVISION = "cfa538a0fddbbd978fefe8966c1aeff7ad409c90"
NLI_LABELS = {"entailment": "true", "contradiction": "false", "neutral": "unverifiable"}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default=BASE)
    parser.add_argument("--base-name", help="Original repository name when --base points to a local copy.")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--learning-rate", type=float, default=3e-6)
    parser.add_argument("--epochs", type=int, default=1)
    parser.add_argument("--batch-size", type=int, default=12)
    args = parser.parse_args()

    set_seed(42)
    torch.set_num_threads(min(4, os.cpu_count() or 1))
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    source = {"revision": BASE_REVISION} if args.base == BASE else {}
    tokenizer = AutoTokenizer.from_pretrained(args.base, **source)
    model = AutoModelForSequenceClassification.from_pretrained(args.base, **source).to(device)
    labels = {index: NLI_LABELS.get(label.lower(), label.lower())
              for index, label in model.config.id2label.items()}
    if set(labels.values()) != set(LABELS):
        raise ValueError("The base model must have entailment, contradiction and neutral classes.")
    model.config.id2label = labels
    model.config.label2id = {label: index for index, label in labels.items()}

    rows = read(DATA / "train.jsonl")
    train_ids, validation_ids = next(GroupShuffleSplit(test_size=.25, random_state=42)
        .split(rows, groups=[row["group"] for row in rows]))
    training = [rows[int(index)] for index in train_ids]
    validation = [rows[int(index)] for index in validation_ids]
    print(f"Fine-tuning on {len(training)} examples with {len(validation)} held for validation.", flush=True)

    # Keep the pretrained language encoder stable while adapting its NLI head.
    model.base_model.requires_grad_(False)
    trainable = [parameter for parameter in model.parameters() if parameter.requires_grad]
    optimizer = torch.optim.AdamW(trainable, lr=args.learning_rate)

    def pack(batch):
        inputs = tokenizer([row["evidence"] for row in batch], [row["claim"] for row in batch],
                           padding=True, truncation=True, max_length=384, return_tensors="pt").to(device)
        targets = torch.tensor([model.config.label2id[row["label"]] for row in batch], device=device)
        return inputs, targets

    def accuracy(examples):
        model.eval()
        correct = 0
        with torch.inference_mode():
            for start in range(0, len(examples), args.batch_size):
                inputs, targets = pack(examples[start:start + args.batch_size])
                correct += int((model(**inputs).logits.argmax(dim=-1) == targets).sum())
        return correct / len(examples)

    before = accuracy(validation)
    initial = [weights.detach().cpu().clone() for weights in trainable]
    steps = 0
    for _ in range(args.epochs):
        model.train()
        model.base_model.eval()
        for indices in torch.randperm(len(training)).split(args.batch_size):
            inputs, targets = pack([training[int(index)] for index in indices])
            optimizer.zero_grad(set_to_none=True)
            model(**inputs, labels=targets).loss.backward()
            optimizer.step()
            steps += 1

    change = sum(float((weights.detach().cpu() - old).square().sum())
                 for weights, old in zip(trainable, initial)) ** .5
    if not change:
        raise RuntimeError("Fine-tuning did not change any model weights.")
    after = accuracy(validation)
    args.output.mkdir(parents=True, exist_ok=True)
    model.save_pretrained(args.output)
    tokenizer.save_pretrained(args.output)
    metadata = {
        "base": args.base_name or args.base,
        "base_revision": BASE_REVISION if (args.base_name or args.base) == BASE else None,
        "training_examples": len(training), "validation_examples": len(validation),
        "validation_before": before, "validation_after": after,
        "epochs": args.epochs, "optimizer_steps": steps, "learning_rate": args.learning_rate,
        "head_weight_change_l2": change,
    }
    (args.output / "training_info.json").write_text(json.dumps(metadata, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(metadata, indent=2), flush=True)


if __name__ == "__main__":
    main()
