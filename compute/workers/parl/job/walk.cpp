// Shorten a program by walking over the set of values it computes. A move drops one or two helper values and looks
// for a single new value that makes every target reachable again. Moves that keep the size are accepted as well, so
// the set drifts until a helper is no longer needed. Any step between two values of the set may be used.
//
// A kick (chance PI per move) adds the one new value that gives a second way to make the most values, then drops every
// helper that became redundant. It keeps a loss of d values with probability exp(-d/KT) and returns to the best set
// when it is more than SLACK above it.
//
// Input, one puzzle a line: id limit registers LENGTH |start| start... |targets| targets... |values| values in program order
// Output, one line per puzzle: id TAB program as JSON, never longer than LENGTH. It can be another program of the same length,
// from which a later run walks on.
// Usage: walk SECONDS SEED
#include <bits/stdc++.h>
using namespace std;
typedef long long ll; typedef __int128 xl;
struct Rng { uint64_t s; uint64_t next(){ s^=s<<13; s^=s>>7; s^=s<<17; return s*0x2545F4914F6CDD1DULL; } int below(int n){ return (next()>>33)%n; } double u(){ return (next()>>11)*0x1p-53; } };
static inline uint64_t mix(uint64_t x){ x*=0x9E3779B97F4A7C15ULL; return x^(x>>29); }
struct Map { // value -> small number, open addressing
  vector<ll> k; vector<int> v; size_t mask=0, used=0;
  void init(int bits){ k.assign(1ull<<bits,0); v.assign(1ull<<bits,0); mask=(1ull<<bits)-1; used=0; }
  size_t slot(ll x) const { size_t i=mix(x)&mask; while(k[i]&&k[i]!=x) i=(i+1)&mask; return i; }
  int get(ll x) const { size_t i=slot(x); return k[i]?v[i]:0; }
  void add(ll x,int d){ size_t i=slot(x); if(!k[i]){ k[i]=x; used++; } v[i]+=d; }
  void set(ll x,int d){ size_t i=slot(x); if(!k[i]){ k[i]=x; used++; } v[i]=d; }
};
struct Puzzle { string id; ll limit; int regs; vector<ll> start,targets,values; };
struct Walk {
  const Puzzle&P; Rng rng;
  vector<ll> val; vector<char> kind; // 0 free slot, 1 start, 2 target, 3 helper
  vector<double> pos; vector<vector<pair<int,int>>> rel; Map at, pairs; // at: value -> slot+1; pairs: how many pairs make a value
  int size=0; vector<char> ok;
  Walk(const Puzzle&p,uint64_t seed):P(p),rng{seed*0x9E3779B97F4A7C15ULL+1}{}
  template<class F> void results(ll a,ll b,F f){ // every value one step from the pair
    xl s=(xl)a+b; if(s<=P.limit) f((ll)s);
    if(a!=b) f(a>b?a-b:b-a);
    s=(xl)a*b; if(s<=P.limit) f((ll)s);
    if(a%b==0) f(a/b); else if(b%a==0) f(b/a);
  }
  template<class F> void partners(ll goal,ll x,F f){ // every y for which some step on x and y makes goal
    xl s;
    if(goal>x) f(goal-x); else if(x>goal) f(x-goal);
    s=(xl)goal+x; if(s<=P.limit) f((ll)s);
    if(goal%x==0) f(goal/x);
    if(x%goal==0) f(x/goal);
    s=(xl)goal*x; if(s<=P.limit) f((ll)s);
  }
  void relate(int v,int w){ // relations of v that use w
    ll seen[6]; int n=0;
    partners(val[v],val[w],[&](ll y){ for(int i=0;i<n;i++) if(seen[i]==y) return; seen[n++]=y; int j=at.get(y); if(j&&j-1!=v){ rel[v].push_back({min(w,j-1),max(w,j-1)}); } });
  }
  void insert(ll x,int k,double p){
    int i=-1; for(size_t j=0;j<kind.size();j++) if(!kind[j]){ i=j; break; }
    if(i<0){ i=kind.size(); kind.push_back(0); val.push_back(0); pos.push_back(0); rel.emplace_back(); }
    val[i]=x; kind[i]=k; pos[i]=p; at.set(x,i+1); rel[i].clear();
    if(at.used*2>at.mask){ int b=63-__builtin_clzll(at.mask+1); int live=0; for(char c:kind) live+=c!=0; while((1ull<<b)<(size_t)live*4) b++; at.init(b); for(size_t j=0;j<kind.size();j++) if(kind[j]) at.set(val[j],j+1); }
    for(int j=0;j<(int)kind.size();j++) if(kind[j]){
      results(x,val[j],[&](ll r){ pairs.add(r,1); });
      if(j!=i&&k!=1) relate(i,j);
      if(j!=i&&kind[j]!=1) relate(j,i);
    }
    if(k!=1){ auto&r=rel[i]; sort(r.begin(),r.end()); r.erase(unique(r.begin(),r.end()),r.end()); }
    size+=k!=1;
    if(pairs.used*2>pairs.mask) rebuild();
  }
  void rebuild(){ int b=63-__builtin_clzll(pairs.mask+1); vector<ll> l; pairs.init(b); int n=kind.size();
    for(int i=0;i<n;i++) if(kind[i]) for(int j=0;j<=i;j++) if(kind[j]) results(val[i],val[j],[&](ll r){ pairs.add(r,1); });
    if(pairs.used*3>pairs.mask) { pairs.init(b+1); for(int i=0;i<n;i++) if(kind[i]) for(int j=0;j<=i;j++) if(kind[j]) results(val[i],val[j],[&](ll r){ pairs.add(r,1); }); } }
  void erase(int i){
    for(int j=0;j<(int)kind.size();j++) if(kind[j]) results(val[i],val[j],[&](ll r){ pairs.add(r,-1); });
    for(int j=0;j<(int)kind.size();j++) if(kind[j]>1&&j!=i){ auto&r=rel[j]; r.erase(remove_if(r.begin(),r.end(),[&](auto&q){ return q.first==i||q.second==i; }),r.end()); }
    kind[i]=0; at.set(val[i],0); rel[i].clear(); size--;
  }
  // Marks what is reachable without the dropped slots; returns the slots that are not.
  vector<int> order_; 
  void reach(const int*drop,int nd,vector<int>&un){
    int n=kind.size(); ok.assign(n,0); un.clear();
    for(int i:order_) if(kind[i]>1&&(nd<1||drop[0]!=i)&&(nd<2||drop[1]!=i)) un.push_back(i);
    for(int i=0;i<n;i++) if(kind[i]==1) ok[i]=1;
    for(bool more=true;more&&!un.empty();){ more=false; size_t w=0;
      for(size_t q=0;q<un.size();q++){ int v=un[q]; bool g=false; for(auto&r:rel[v]) if(ok[r.first]&&ok[r.second]){ g=true; break; }
        if(g){ ok[v]=1; more=true; } else un[w++]=v; }
      un.resize(w); }
  }
  void reorder(){ order_.clear(); for(int i=0;i<(int)kind.size();i++) if(kind[i]>1) order_.push_back(i); sort(order_.begin(),order_.end(),[&](int a,int b){ return pos[a]<pos[b]; }); }
  // A program for the current set, or empty when it does not fit into the registers.
  vector<array<int,4>> program(int tries){
    vector<array<int,4>> prog; reorder(); int n=kind.size();
    vector<int> line; vector<char> done(n,0); for(int i=0;i<n;i++) done[i]=kind[i]==1;
    { vector<int> wait=order_; for(bool more=true;more&&!wait.empty();){ more=false; vector<int> rest;
        for(int v:wait){ bool g=false; for(auto&r:rel[v]) if(done[r.first]&&done[r.second]){ g=true; break; }
          if(g){ done[v]=1; line.push_back(v); more=true; } else rest.push_back(v); } wait=rest; }
      if(!wait.empty()) return prog; }
    int T=line.size(); vector<int> when(n,-1); vector<pair<int,int>> pick(n); vector<int> last(n);
    auto peak=[&](bool noisy)->int{ // choose steps from the end, keeping few values alive
      for(int i=0;i<n;i++) when[i]=-1; for(int t=0;t<T;t++) when[line[t]]=t;
      fill(last.begin(),last.end(),-1); int live=0,worst=0;
      for(int t=T-1;t>=0;t--){ int v=line[t]; bool used=last[v]>=0; worst=max(worst,live+(used?0:1)); if(used) live--;
        double best=1e18; pair<int,int> b{-1,-1};
        for(auto&r:rel[v]){ int x=r.first,y=r.second; if(when[x]>=t||when[y]>=t) continue;
          double c=(last[x]<0?1e4-when[x]:0)+(y!=x&&last[y]<0?1e4-when[y]:0); if(noisy) c+=rng.u()*T*0.5; if(c<best){ best=c; b=r; } }
        pick[v]=b; if(last[b.first]<0){ last[b.first]=t; live++; } if(last[b.second]<0){ last[b.second]=t; live++; } }
      return max(worst,live); };
    int now=peak(false);
    for(int k=0;k<tries&&now>P.regs;k++){ // move one value later or earlier and keep what does not hurt
      vector<int> old=line; int a=rng.below(T),b=max(0,min(T-1,a+rng.below(41)-20)); int v=line[a]; line.erase(line.begin()+a); line.insert(line.begin()+b,v);
      fill(done.begin(),done.end(),0); for(int i=0;i<n;i++) done[i]=kind[i]==1; bool good=true;
      for(int u:line){ bool g=false; for(auto&r:rel[u]) if(done[r.first]&&done[r.second]){ g=true; break; } if(!g){ good=false; break; } done[u]=1; }
      int then=good?peak(false):999; if(then<=now) now=then; else line=old; }
    if(now>P.regs) return prog; peak(false);
    for(int t=0;t<T;t++) pos[line[t]]=t; reorder();
    vector<int> where(n,-1); vector<int> free_; vector<char> busy(P.regs,0); 
    for(size_t i=0;i<P.start.size();i++){ int s=at.get(P.start[i])-1; if(where[s]<0&&last[s]>=0){ where[s]=i; busy[i]=1; } }
    for(int r=0;r<P.regs;r++) if(!busy[r]) free_.push_back(r);
    for(int t=0;t<T;t++){ int v=line[t],x=pick[v].first,y=pick[v].second; ll a=val[x],b=val[y],g=val[v]; int op; bool flip=false;
      if((xl)a+b==g) op='+'; else if((xl)a*b==g) op='*'; else if(a-b==g) op='-'; else if(b-a==g){ op='-'; flip=true; } else if(a%b==0&&a/b==g) op='/'; else { op='/'; flip=true; }
      int i=where[flip?y:x],j=where[flip?x:y]; if(last[x]==t) free_.push_back(where[x]); if(y!=x&&last[y]==t) free_.push_back(where[y]);
      if(free_.empty()) return {}; int r=free_.back(); free_.pop_back(); where[v]=r; prog.push_back({op,i,j,r}); if(last[v]<0) free_.push_back(r); }
    return prog;
  }
  long moves=0,swaps=0,cuts=0,unfit=0,kicks=0,kacc=0,kgain=0; double PI=getenv("PI")?atof(getenv("PI")):0.05, KT=getenv("KT")?atof(getenv("KT")):0.5; int SLACK=getenv("SLACK")?atoi(getenv("SLACK")):3;
  vector<array<int,4>> run(double seconds,int length){
    at.init(12); pairs.init(20); vector<array<int,4>> best; int bestn=length;
    for(ll s:P.start) if(!at.get(s)) insert(s,1,-1);
    unordered_set<ll> goal(P.targets.begin(),P.targets.end()); double t=0;
    for(ll v:P.values) if(!at.get(v)) insert(v,goal.count(v)?2:3,t++);
    struct State { vector<pair<double,pair<ll,int>>> v; };
    auto keep=[&]{ State s; for(int i:order_) s.v.push_back({pos[i],{val[i],kind[i]}}); return s; };
    auto back=[&](const State&s){ unordered_set<ll> w; for(auto&x:s.v) w.insert(x.second.first); for(int i=0;i<(int)kind.size();i++) if(kind[i]>1&&!w.count(val[i])) erase(i); for(auto&x:s.v){ int j=at.get(x.second.first); if(!j) insert(x.second.first,x.second.second,x.first); else pos[j-1]=x.first; } reorder(); };
    reorder(); State good,bestS; bool have=false,haveB=false;
    { auto p=program(300); if(!p.empty()){ have=true; if((int)p.size()<bestn){ best=p; bestn=p.size(); } } } reorder(); good=keep(); bestS=good; haveB=have;
    vector<int> un,left,got; vector<ll> cand; auto t0=chrono::steady_clock::now(); long since=0; ll tabu[64]={0}; int ti=0;
    for(long it=0;;it++){ if(!(it&63)&&chrono::duration<double>(chrono::steady_clock::now()-t0).count()>seconds) break;
      moves++; vector<int> help; for(int i:order_) if(kind[i]==3) help.push_back(i); if(help.empty()) break;
      if(PI>0&&rng.u()<PI&&order_.size()>2){ // kick: add one new value that gives a second way to make several values, then drop what it makes redundant
        int v=order_[rng.below(order_.size())]; vector<int> any; for(int i=0;i<(int)kind.size();i++) if(kind[i]&&i!=v) any.push_back(i);
        int x=any[rng.below(any.size())]; ll bm=0; int bu=1,seen=0;
        partners(val[v],val[x],[&](ll m){ if(m<=0||at.get(m)||pairs.get(m)<=0) return; int u=0;
          for(int w:order_) { bool g=false; partners(val[w],m,[&](ll y){ int j=at.get(y); if(j&&j-1!=w) g=true; }); u+=g; }
          if(u>bu){ bu=u; bm=m; seen=1; } else if(u==bu&&bm&&rng.below(++seen)==0) bm=m; });
        if(!bm) continue; kicks++;
        State S=keep(); int before=size; insert(bm,3,pos[v]-0.5); reorder();
        vector<int> hs; for(int i:order_) if(kind[i]==3&&val[i]!=bm) hs.push_back(i);
        for(int q=hs.size()-1;q>0;q--) swap(hs[q],hs[rng.below(q+1)]);
        for(int h:hs){ if(kind[h]!=3) continue; int dd[1]={h}; reach(dd,1,un); bool lost=false; for(int w:un) if(kind[w]==2) lost=true; if(lost) continue;
          erase(h); for(int w:un) if(kind[w]==3) erase(w); reorder(); }
        reach(nullptr,0,un); for(int w:un) if(kind[w]==3) erase(w); reorder();
        int delta=size-before;
        if(delta>0&&rng.u()>exp(-delta/KT)){ back(S); continue; }
        kacc++; if(delta<0) kgain-=delta;
        if(size<bestn){ since=0; auto p=program(400); if(p.empty()){ unfit++; if(have) back(good); } else { have=true; good=keep(); if((int)p.size()<=bestn){ best=p; bestn=p.size(); bestS=good; } } }
        else if(size>bestn+SLACK&&haveB){ back(bestS); }
        continue; }
      int d[2]={help[rng.below(help.size())],-1},nd=1;
      if(help.size()>1&&rng.u()<0.6){ int o; if(rng.u()<0.5){ int a=find(help.begin(),help.end(),d[0])-help.begin(); o=help[max(0,min((int)help.size()-1,a+rng.below(9)-4))]; } else o=help[rng.below(help.size())]; if(o!=d[0]) d[nd++]=o; }
      reach(d,nd,un); int lost=0; for(int v:un) lost+=kind[v]==2;
      ll add=0; int gain=0; double where_=0;
      if(lost){ if(un.size()>8) continue; int o; do o=un[rng.below(un.size())]; while(kind[o]!=2&&rng.u()<0.5);
        // new values from which one more step on a reachable value makes o
        int seen=0,bestgain=-1; ll hit=0; int nk=kind.size();
        auto test=[&](ll m){
          if(pairs.get(m)<=1||at.get(m)) return;  // the lost value and its partner always make m for(ll z:tabu) if(z==m&&nd==1) return;
          // every other lost value needs a way too; check m first against the rest, then that m itself is reachable
          left=un; int miss=lost; got.clear();
          for(bool more=true;more&&miss;){ more=false; size_t w=0;
            for(size_t q=0;q<left.size();q++){ int v=left[q]; bool g=false; 
              partners(val[v],m,[&](ll y){ if(y==m) g=true; else { int j=at.get(y); if(j&&ok[j-1]&&j-1!=v) g=true; } });
              if(!g) for(auto&r:rel[v]) if(ok[r.first]&&ok[r.second]){ g=true; break; }
              if(g){ ok[v]=1; got.push_back(v); more=true; miss-=kind[v]==2; } else left[w++]=v; }
            left.resize(w); }
          for(int v:got) ok[v]=0;
          if(miss) return;
          bool g=false; for(int i=0;i<nk&&!g;i++) if(kind[i]&&ok[i]) partners(m,val[i],[&](ll y){ int j=at.get(y); if(j&&ok[j-1]) g=true; });
          if(!g) return;
          int gn=nd-1+(int)left.size(); if(gn<bestgain) return; if(gn>bestgain){ bestgain=gn; seen=0; }
          if(rng.below(++seen)==0) hit=m; };
        cand.clear(); auto offer=[&](ll m){ if(m>0){ cand.push_back(m); __builtin_prefetch(&pairs.k[mix(m)&pairs.mask]); __builtin_prefetch(&pairs.v[mix(m)&pairs.mask]); } };
        for(int i=0;i<nk;i++) if(kind[i]&&ok[i]) partners(val[o],val[i],offer);
        for(ll m:cand) test(m);
        if(val[o]%2==0) test(val[o]/2); { ll r=llround(sqrtl((long double)val[o])); if(r*r==val[o]) test(r); }
        if(bestgain<0) continue; add=hit; gain=bestgain; where_=1e9; for(int v:un) where_=min(where_,pos[v]); where_-=0.5; }
      else gain=nd+(int)un.size();
      for(int k=0;k<nd;k++){ tabu[ti++&63]=val[d[k]]; erase(d[k]); } if(add) insert(add,3,where_); reorder();
      reach(nullptr,0,un); for(int v:un) if(kind[v]==3) erase(v); reorder(); 
      swaps+=gain==0; cuts+=gain>0; since++;
      if((gain>0&&size<bestn)||since>=400){ since=0; auto p=program(gain>0?400:200);
        if(p.empty()){ unfit++; if(have) back(good); }
        else { have=true; good=keep(); if((int)p.size()<=bestn){ best=p; bestn=p.size(); bestS=good; haveB=true; } } }
    }
    return best;
  }
};
int main(int c,char**v){ double sec=atof(v[1]); uint64_t seed=atoll(v[2]); string line;
  while(getline(cin,line)){ istringstream in(line); Puzzle p; int n,len; in>>p.id>>p.limit>>p.regs>>len>>n; p.start.resize(n); for(auto&x:p.start) in>>x; in>>n; p.targets.resize(n); for(auto&x:p.targets) in>>x; in>>n; p.values.resize(n); for(auto&x:p.values) in>>x;
    Walk w(p,seed); auto best=w.run(sec,len); fprintf(stderr,"%s %d %zu moves %ld swaps %ld cuts %ld unfit %ld set %d kicks %ld acc %ld kgain %ld\n",p.id.c_str(),len,best.empty()?len:best.size(),w.moves,w.swaps,w.cuts,w.unfit,w.size,w.kicks,w.kacc,w.kgain);
    if(!best.empty()){ printf("%s\t[",p.id.c_str()); for(size_t i=0;i<best.size();i++) printf("%s[\"%c\",%d,%d,%d]",i?",":"",best[i][0],best[i][1],best[i][2],best[i][3]); puts("]"); fflush(stdout); } } }
