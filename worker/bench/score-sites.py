"""Compare establishment-name search with candidates from a strictly earlier ledger."""

import argparse
import json
from collections import Counter
from datetime import date
from itertools import zip_longest
from pathlib import Path


def score(reference, predictions):
    counts = Counter(rows=0, prior=0, prior_correct=0, conflicts=0, lost=0)
    reasons = Counter()
    seen = set()
    for line, (label, result) in enumerate(zip_longest(reference, predictions), 1):
        if not label or not result:
            raise ValueError("different lengths")
        q, answer = json.loads(label), json.loads(result)
        truth = q["truth"]
        if not isinstance(truth, str) or len(truth) != 13 or not truth.isascii() or not truth.isdigit() or truth in seen:
            raise ValueError(f"invalid or repeated label on line {line}")
        seen.add(truth)
        fields = ("as_of", "establishment_number", "service_code")
        if answer["row"] != line or any(q[k] != answer[k] for k in fields):
            raise ValueError(f"misaligned output on line {line}")
        if answer["status"] not in ("candidates", "not_found"):
            raise ValueError(f"unexpected confirmation on line {line}")
        relation = answer["relation"]
        reason = relation["reason"]
        if "observed_on" in relation and date.fromisoformat(relation["observed_on"]) >= date.fromisoformat(q["as_of"]):
            raise ValueError(f"same-day or future observation on line {line}")
        if reason in ("prior", "municipal", "related_service"):
            if not relation.get("observed_on") or relation["legal_entity_number"] != answer["candidates"][0]:
                raise ValueError(f"missing or inconsistent evidence on line {line}")
            counts[reason] += 1
            counts[reason + "_correct"] += relation["legal_entity_number"] == truth
        elif "legal_entity_number" in relation:
            raise ValueError(f"unexpected operator on line {line}")
        reasons[reason] += 1
        counts["rows"] += 1
        counts["conflicts"] += answer["conflict"]
        before = [r["legal_entity_number"] for r in answer["name_search"]["results"]]
        after = answer["candidates"]
        counts["lost"] += truth in before[:5] and truth not in after[:5]
        for limit in (1, 5):
            counts[f"before_{limit}"] += truth in before[:limit]
            counts[f"after_{limit}"] += truth in after[:limit]
    if not seen:
        raise ValueError("empty sample")
    return {**counts, "reasons": dict(reasons)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference", type=Path)
    parser.add_argument("predictions", type=Path)
    args = parser.parse_args()
    with args.reference.open(encoding="utf8") as ref, args.predictions.open(encoding="utf8") as pred:
        print(json.dumps(score(ref, pred)))
