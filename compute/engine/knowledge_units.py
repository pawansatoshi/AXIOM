"""Exact SI conversions and selected classical mechanics formulas."""
from fractions import Fraction
import re

UNITS={"m":("length",1),"cm":("length","0.01"),"mm":("length","0.001"),"km":("length",1000),"in":("length","0.0254"),"ft":("length","0.3048"),"kg":("mass",1),"g":("mass","0.001"),"mg":("mass","0.000001"),"s":("time",1),"min":("time",60),"h":("time",3600),"m/s":("speed",1),"km/h":("speed","5/18"),"J":("energy",1),"kJ":("energy",1000)}
def number(x):
    if type(x) not in (str,int,float) or not re.fullmatch(r"[+-]?[0-9]{1,30}(?:\.[0-9]{1,30})?",str(x)):
        raise ValueError("expected bounded decimal")
    return Fraction(str(x))
def convert(value,source,target):
    if source not in UNITS or target not in UNITS or UNITS[source][0]!=UNITS[target][0]:
        raise ValueError("incompatible or unknown units")
    result=number(value)*Fraction(UNITS[source][1])/Fraction(UNITS[target][1])
    return {"engine":"unit-conversion","answer":str(result),"unit":target,"ai_used":False}
def mechanics(formula,**values):
    definitions={"force":(("mass","acceleration"),"N",lambda m,a:m*a),"kinetic_energy":(("mass","speed"),"J",lambda m,v:m*v*v/2),"speed":(("distance","time"),"m/s",lambda d,t:d/t)}
    if formula not in definitions:
        raise ValueError("unknown formula")
    fields,unit,fn=definitions[formula]
    if set(values)!=set(fields):
        raise ValueError("incorrect formula inputs")
    args=[number(values[k]) for k in fields]
    if any(values.get(k) is not None and number(values[k])<0 for k in ("mass","speed","distance","time")):
        raise ValueError("negative magnitude")
    return {"engine":"classical-mechanics","formula":formula,"answer":str(fn(*args)),"unit":unit,"assumptions":"SI inputs; classical mechanics","ai_used":False}
