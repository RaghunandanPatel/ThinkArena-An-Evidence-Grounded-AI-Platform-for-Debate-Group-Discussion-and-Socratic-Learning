"""Generate a deterministic, balanced synthetic domain test fixture and seed training data."""
import hashlib
import json
import random
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
LABELS = ("true", "false", "unverifiable")
DOMAINS = ("Economics", "Finance", "Football", "Cricket")


def scenario(domain, group, rng):
    a, b = rng.sample(range(14, 96), 2)
    period = 2031 + (group % 5)
    if domain == "Economics":
        subject = f"District E{group:03d}"
        field = "the employed share of surveyed adults"
        unit = "%"
        document = "the district labour survey"
        unknown = f"The median real wage in {subject} fell in {period}."
    elif domain == "Finance":
        subject = f"Fund F{group:03d}"
        field = "the portfolio share allocated to investment-grade bonds"
        unit = "%"
        document = "the fund allocation statement"
        unknown = f"{subject} had a higher risk-adjusted return than its benchmark in {period}."
    elif domain == "Football":
        subject = f"Club B{group:03d}"
        field = "the number of league points earned"
        unit = " points"
        document = "the competition's final standings"
        unknown = f"{subject} scored first in its final league match of {period}."
    else:
        subject = f"Batter C{group:03d}"
        field = "the number of runs scored"
        unit = " runs"
        document = "the official match scorecard"
        unknown = f"{subject} hit a six on the first delivery they faced in {period}."
    evidence = f"Fictional benchmark excerpt from {document}. For {subject} in {period}, {field} was {a}{unit}. This excerpt records no other outcome."
    statement = f"For {subject} in {period}, {field} was "
    return [(statement + f"{a}{unit}.", evidence, "true"),
            (statement + f"{b}{unit}.", evidence, "false"),
            (unknown, evidence, "unverifiable")]


def generate():
    DATA.mkdir(exist_ok=True)
    rng = random.Random(781127)
    for split, indices in (("train", range(1, 19)), ("test", range(101, 135))):
        rows = []
        for domain in DOMAINS:
            for group in indices:
                for claim, evidence, label in scenario(domain, group, rng):
                    rows.append(dict(id=f"{domain}-{group}-{label}", group=f"{domain}-{group}",
                                     domain=domain, claim=claim, evidence=evidence, label=label,
                                     provenance="synthetic-controlled"))
        # The public natural-language corpus is added during training only.
        rng.shuffle(rows)
        (DATA / f"{split}.jsonl").write_text(
            "".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")
    digest = hashlib.sha256((DATA / "test.jsonl").read_bytes()).hexdigest()
    (DATA / "test.sha256").write_text(digest + "\n", encoding="ascii")


def read(path):
    with Path(path).open(encoding="utf-8") as handle:
        return [json.loads(line) for line in handle if line.strip()]


def check(training, heldout):
    def normalized(value):
        return re.sub(r"\W+", " ", value.casefold()).strip()
    for field in ("claim", "evidence"):
        shared = {normalized(row[field]) for row in training} & {normalized(row[field]) for row in heldout}
        if shared:
            raise ValueError(f"Leakage in {field}: {len(shared)} repeated strings")
    if {row.get("group") for row in training if row.get("group")} & {row["group"] for row in heldout}:
        raise ValueError("A scenario group crosses train and test")
    for domain in DOMAINS:
        for label in LABELS:
            if sum(row["domain"] == domain and row["label"] == label for row in heldout) != 34:
                raise ValueError("Held-out domains must have 34 cases per class")


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--generate", action="store_true")
    parser.add_argument("--extra-train", type=Path, action="append", default=[])
    arguments = parser.parse_args()
    if arguments.generate:
        generate()
    actual = hashlib.sha256((DATA / "test.jsonl").read_bytes()).hexdigest()
    if actual != (DATA / "test.sha256").read_text().strip():
        raise ValueError("Held-out file differs from its frozen hash")
    check(read(DATA / "train.jsonl") + [r for path in arguments.extra_train for r in read(path)],
          read(DATA / "test.jsonl"))
    print("Leakage checks passed. Held-out test has 102 claims per domain.")
