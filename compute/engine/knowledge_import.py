"""Import owner-reviewed reference records from a local JSONL file."""
import argparse
import json
from pathlib import Path
from .knowledge_retrieval import initialize

def records(source):
    with Path(source).open(encoding="utf-8") as stream:
        for line in stream:
            if len(line)>500000:
                raise ValueError("reference line too large")
            if line.strip():
                yield json.loads(line)

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source")
    parser.add_argument("database")
    parser.add_argument("--rights-reviewed",action="store_true",required=True)
    args=parser.parse_args()
    initialize(args.database,records(args.source))

if __name__=="__main__":
    main()
