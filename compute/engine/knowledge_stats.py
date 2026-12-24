"""Bounded exact descriptive statistics for numeric datasets."""
from fractions import Fraction
from collections import Counter

def describe(values):
    if not isinstance(values,list) or not 1<=len(values)<=10000:
        raise ValueError("provide 1 to 10000 values")
    if any(type(x) not in (int,float,str) or len(str(x))>64 for x in values):
        raise ValueError("invalid numeric value")
    data=[]
    for x in values:
        s=str(x)
        import re
        if not re.fullmatch(r"[+-]?[0-9]{1,30}(?:\.[0-9]{1,30})?",s):
            raise ValueError("expected bounded decimal")
        data.append(Fraction(s))
    data.sort()
    n=len(data)
    mean=sum(data)/n
    counts=Counter(data)
    frequency=max(counts.values())
    return {"engine":"descriptive-statistics","ai_used":False,"count":n,
            "mean":str(mean),"median":str((data[(n-1)//2]+data[n//2])/2),
            "minimum":str(data[0]),"maximum":str(data[-1]),
            "range":str(data[-1]-data[0]),
            "population_variance":str(sum((x-mean)**2 for x in data)/n),
            "modes":[str(x) for x in sorted(counts) if counts[x]==frequency] if frequency>1 else []}
