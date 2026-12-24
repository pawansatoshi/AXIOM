"""Offline, provenance-preserving retrieval from owner-supplied licensed records."""
import re
import sqlite3
from contextlib import closing

def search(database,query,limit=5):
    if not isinstance(query,str) or len(query)>500 or type(limit) is not int or not 1<=limit<=20:
        raise ValueError("invalid search")
    terms=re.findall(r"[^\W_]+",query,flags=re.UNICODE)[:12]
    if not terms:
        return []
    match=" OR ".join('"'+term+'"' for term in terms)
    from pathlib import Path
    uri=Path(database).resolve().as_uri()+"?mode=ro"
    with closing(sqlite3.connect(uri,uri=True)) as db:
        rows=db.execute("SELECT title,source,license,excerpt FROM records WHERE records MATCH ? ORDER BY bm25(records) LIMIT ?",(match,limit)).fetchall()
    return [{"title":t,"source":s,"license":l,"excerpt":e} for t,s,l,e in rows]

def initialize(database,records):
    """Import only records whose redistribution rights have been checked by the owner."""
    from pathlib import Path
    if Path(database).exists():
        raise FileExistsError(database)
    with closing(sqlite3.connect(database)) as db:
        with db:
            db.execute("CREATE VIRTUAL TABLE records USING fts5(title,source UNINDEXED,license UNINDEXED,excerpt)")
            for record in records:
                fields=[record[k] for k in ("title","source","license","excerpt")]
                if any(not isinstance(x,str) or not x.strip() or len(x)>100000 for x in fields):
                    raise ValueError("invalid reference record")
                db.execute("INSERT INTO records VALUES (?,?,?,?)",fields)
