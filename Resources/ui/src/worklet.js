/* WavePolyChrome DSP - divide-down polyphonic combo synth (architecture of the late-70s Italian combo string machines).
   Plain ES5-ish so it runs in an AudioWorklet, in a ScriptProcessor fallback and in node tests. */
function PolyDSP(sr){
  var S=this; S.sr=sr;
  var TWO_PI=Math.PI*2;
  S.post=null;
  // ---------- parameters ----------
  S.p={};
  // ---------- key state ----------
  var gate=new Uint8Array(128), held=new Uint8Array(128), vel=new Float32Array(128);
  var pe=new Float32Array(128), se=new Float32Array(128), ee=new Float32Array(128), ce=new Float32Array(128);
  var active=[]; var isAct=new Uint8Array(128);
  var sustainPedal=0, bend=0, modWheel=0, after=0, swell=1;
  // ---------- divide-down generators ----------
  var P=new Float64Array(12), PC=[new Float64Array(12),new Float64Array(12),new Float64Array(12)];
  var incTop=new Float64Array(12);
  for(var i=0;i<12;i++){ incTop[i]=440*Math.pow(2,(108+i-69)/12)/sr; P[i]=Math.random()*256; PC[0][i]=Math.random()*256; PC[1][i]=Math.random()*256; PC[2][i]=Math.random()*256; }
  var SC=new Float64Array(10); for(i=0;i<10;i++) SC[i]=Math.pow(2,-i);
  var choirDet=[Math.pow(2,-7/1200),1,Math.pow(2,6/1200)];
  var curMod=1, curModC=[1,1,1];
  // wave helpers (polyBLEP)
  function blep(t,dt){ if(t<dt){var x=t/dt;return x+x-x*x-1;} if(t>1-dt){var y=(t-1)/dt;return y*y+y+y+1;} return 0; }
  // lookup tables: pitch class and divider depth for every note (avoids % and / in the inner loop)
  var NPC=new Int32Array(160), NSC=new Float64Array(160);
  for(i=0;i<160;i++){ var nn0=i-16; if(nn0<12||nn0>119){ NPC[i]=-1; continue; } var pc0=nn0%12; NPC[i]=pc0; NSC[i]=SC[((108+pc0-nn0)/12)|0]; }
  function saw(arr,n,m){ var j=n+16, pc=NPC[j]; if(pc<0) return 0; var sc=NSC[j]; var t=arr[pc]*sc; t-=(t|0); var dt=incTop[pc]*m*sc;
    var v=2*t-1; if(t<dt){var x=t/dt; v-=x+x-x*x-1;} else if(t>1-dt){var y=(t-1)/dt; v-=y*y+y+y+1;} return v; }
  function sq(arr,n,m){ var j=n+16, pc=NPC[j]; if(pc<0) return 0; var sc=NSC[j]; var t=arr[pc]*sc; t-=(t|0); var dt=incTop[pc]*m*sc;
    var v=t<0.5?1:-1; v+=blep(t,dt); var t2=t+0.5; if(t2>=1)t2-=1; v-=blep(t2,dt); return v; }
  function pul(arr,n,m,pw){ var j=n+16, pc=NPC[j]; if(pc<0) return 0; var sc=NSC[j]; var t=arr[pc]*sc; t-=(t|0); var dt=incTop[pc]*m*sc;
    var v=t<pw?1:-1; v+=blep(t,dt); var t2=t-pw; if(t2<0)t2+=1; v-=blep(t2,dt); return v; }
  // ---------- filters ----------
  function SVF(){ this.ic1=0; this.ic2=0; this.k=1; this.a1=0; this.a2=0; this.a3=0; this.lp=0; this.bp=0; this.hp=0; }
  SVF.prototype.set=function(fc,q){ if(fc<20)fc=20; if(fc>sr*0.45)fc=sr*0.45; var g=Math.tan(Math.PI*fc/sr); this.k=1/q; this.a1=1/(1+g*(g+this.k)); this.a2=g*this.a1; this.a3=g*this.a2; };
  SVF.prototype.run=function(v0){ var v3=v0-this.ic2; var v1=this.a1*this.ic1+this.a2*v3; var v2=this.ic2+this.a2*this.ic1+this.a3*v3; this.ic1=2*v1-this.ic1; this.ic2=2*v2-this.ic2; this.lp=v2; this.bp=v1; this.hp=v0-this.k*v1-v2; return v2; };
  function OnePole(){ this.z=0; this.a=0; }
  OnePole.prototype.set=function(fc){ this.a=Math.exp(-TWO_PI*fc/sr); };
  OnePole.prototype.run=function(x){ this.z=x+(this.z-x)*this.a; return this.z; };
  // ---------- delay line (BBD-ish) ----------
  function Delay(size){ this.b=new Float32Array(size); this.m=size-1; this.w=0; }
  Delay.prototype.write=function(x){ this.b[this.w]=x; this.w=(this.w+1)&this.m; };
  Delay.prototype.read=function(d){ var r=this.w-1-d; var ri=Math.floor(r); var f=r-ri; var a=this.b[ri&this.m], c=this.b[(ri-1)&this.m]; return a+(c-a)*f; };
  var DSIZE=8192;
  // ensemble chorus: 3 taps, slow + fast LFO at 120 deg (the Polychrome's slow & fast delay lines)
  function Ensemble(){ this.d=new Delay(DSIZE); this.lp=[new OnePole(),new OnePole(),new OnePole()]; for(var j=0;j<3;j++) this.lp[j].set(7500); this.L=0; this.R=0; this.t=[0,0,0]; this.tt=[0,0,0]; this.st=[0,0,0]; this.e=0; }
  // called every 16 samples: target delay times, then linear ramp per sample
  Ensemble.prototype.ctl=function(depth,ps,pf,slowAmt,fastAmt){
    var base=0.0055*sr, sd=0.0019*sr*slowAmt*depth, fd=0.00028*sr*fastAmt*depth;
    for(var j=0;j<3;j++){ var o=j*2.0944; var tg=base+sd*Math.sin(ps+o)+fd*Math.sin(pf+o); if(this.tt[j]===0) this.t[j]=tg; this.st[j]=(tg-this.t[j])/16; this.tt[j]=tg; }
  };
  Ensemble.prototype.run=function(x,depth){
    this.d.write(x);
    var t=this.t, st=this.st; t[0]+=st[0]; t[1]+=st[1]; t[2]+=st[2];
    var t0=this.lp[0].run(this.d.read(t[0]));
    var t1=this.lp[1].run(this.d.read(t[1]));
    var t2=this.lp[2].run(this.d.read(t[2]));
    var dry=1-depth*0.75;
    this.L=x*dry+(t0+0.5*t1)*depth*0.8; this.R=x*dry+(t2+0.5*t1)*depth*0.8;
  };
  // phaser: 6 allpass stages, feedback ("Emphasis")
  function Phaser(){ this.z=new Float64Array(6); this.fb=0; }
  Phaser.prototype.run=function(x,a,emph){
    var y=x+this.fb*emph;
    for(var j=0;j<6;j++){ var o=a*y+this.z[j]; this.z[j]=y-a*o; y=o; }
    this.fb=y; return y;
  };
  // ---------- section state ----------
  var percF=new SVF(), percG=new SVF(), strHP=new SVF(), strF=new SVF(), strF2=new SVF(), ensF=new SVF(), ensBP=new SVF(), choLP=new SVF(), choF=new SVF();
  var form=[new SVF(),new SVF(),new SVF()];
  strHP.set(110,0.7);
  var ensStr=new Ensemble(), ensSlow=new Ensemble(), choEns=new Ensemble();
  var honk=new Delay(DSIZE), musette=new Delay(DSIZE);
  var phL=new Phaser(), phR=new Phaser();
  var dcL=0, dcR=0, dcxL=0, dcxR=0;
  // paraphonic drivers (one ADSR per section, as on the original's VCF drivers)
  var gEnv=0, gStage=0, eEnv=0, eStage=0; // stage 0 idle,1 attack,2 decay/sustain,3 release
  // LFOs
  var phLfo=0, trLfo=0, vibLfo=0, ensS=0, ensF2=0, slS=0, slF=0, muL=0, honkL=0, drift=[0,0,0], driftT=[0,0,0];
  var noiseB=0; var seed=22222;
  function rnd(){ seed=(seed*1103515245+12345)&0x7fffffff; return seed/1073741824-1; }
  // derived (recomputed on param change)
  var D={};
  var PERC=[
    {w:[[0,0,.55],[1,12,.25],[0,-12,.18]], dec:2.8, cut:2600, q:.75, br:.55, gtr:0, honk:0}, // Piano
    {w:[[1,0,.45],[0,12,.38],[2,0,.3]], dec:1.5, cut:6500, q:1.6, br:.9, gtr:0, honk:0},     // Harpsichord
    {w:[[0,0,.55],[1,12,.25],[0,-12,.18]], dec:2.4, cut:3000, q:.8, br:.6, gtr:0, honk:1},   // Honky tonk
    {w:[[2,0,.7],[0,12,.2]], dec:1.0, cut:2300, q:3.2, br:.6, gtr:0, honk:0},                 // Clavichord
    {w:[[1,0,.5],[0,0,.4]], dec:2.2, cut:850, q:4.2, br:.2, gtr:3.2, honk:0},                 // Electric guitar
    {w:[[0,0,.6],[1,0,.2]], dec:1.3, cut:1300, q:1.1, br:.3, gtr:1.4, honk:0},                // Classic guitar
    {w:[[0,0,.5],[1,12,.3],[0,-12,.2]], dec:1, cut:2000, q:1, br:.4, gtr:0, honk:0}           // Free
  ];
  var ENS=[
    {w:[[0,0,.6],[0,-12,.4]], cut:1.0, env:3.0, bp:0},          // Brass
    {w:[[1,0,.5],[2,12,.3]], cut:1.3, env:.6, bp:.7, bpf:1350}, // Reed
    {w:[[1,0,.5],[1,12,.35],[0,-12,.15]], cut:1.6, env:.3, bp:.6, bpf:1800, mus:1} // Accordion
  ];
  var CHO=[
    {f:[[300,1],[870,.5],[2240,.22]], lp:1900},
    {f:[[700,1],[1220,.6],[2600,.3]], lp:3200},
    {f:[[420,1],[2000,.45],[2850,.38]], lp:4300},
    {f:[[600,.6],[1100,.4],[2500,.2]], lp:0}
  ];
  function ex(t){ return Math.exp(-1/(Math.max(t,0.0005)*sr)); }
  function v(k,d){ var x=S.p[k]; return x===undefined?d:x; }
  S.recalc=function(){
    var pp=v('perc_preset',0)|0, pr=PERC[pp], free=pp===6;
    D.pp=pr; D.pFree=free;
    var dk=v('perc_decay',.5), bk=v('perc_bril',.5), qk=v('perc_emph',.3);
    D.pDec=free?0.1*Math.pow(2,dk*6):pr.dec*Math.pow(2,(dk-.5)*3);
    D.pCut=free?150*Math.pow(2,bk*7):pr.cut*Math.pow(2,(bk-.5)*4);
    D.pQ=free?0.5+qk*9:Math.max(.5,pr.q*(0.4+1.2*qk));
    D.pDecC=ex(D.pDec/6.9); D.pRelC=ex(v('perc_sus',0)>.5?D.pDec/4:0.12/6.9);
    D.pVol=v('perc_on',0)>.5?v('perc_vol',.7):0;
    D.pTrem=v('perc_trem',0);
    D.sAtt=ex(0.003*Math.pow(2,v('str_att',.25)*10)/2.2); D.sRel=ex(0.02*Math.pow(2,v('str_rel',.4)*8)/6.9);
    D.sCut=300*Math.pow(2,v('str_bril',.6)*6);
    D.sVol=v('str_on',1)>.5?v('str_vol',.7):0;
    D.sFt=[v('str_16',0),v('str_8',1),v('str_4',0)];
    D.sEns=v('str_ens',.6);
    var nf=(D.sFt[0]>.5?1:0)+(D.sFt[1]>.5?1:0)+(D.sFt[2]>.5?1:0); D.sNorm=0.17/Math.sqrt(Math.max(1,nf));
    var ep=v('ens_preset',0)|0; D.ep=ENS[ep]; D.epi=ep;
    var ea=0.003*Math.pow(2,v('ens_att',.2)*10);
    D.eAtt=ex(ea/2.2); D.eRel=ex(0.02*Math.pow(2,v('ens_sus',.35)*8)/6.9);
    D.eDrvAtt=ea;
    D.eCut=200*Math.pow(2,v('ens_bril',.55)*6.5); D.eQ=0.6+v('ens_emph',.3)*8;
    D.eVol=v('ens_on',0)>.5?v('ens_vol',.6):0;
    var cp=v('cho_preset',0)|0; D.cp=CHO[cp]; D.cFree=cp===3;
    D.cAtt=ex(0.01*Math.pow(2,v('cho_att',.35)*8)/2.2); D.cRel=ex(0.05*Math.pow(2,v('cho_sus',.5)*7)/6.9);
    var ck=v('cho_cut',.6), rk=v('cho_res',.3);
    D.cCut=D.cFree?200*Math.pow(2,ck*6.3):D.cp.lp*Math.pow(2,(ck-.6)*3);
    D.cQ=D.cFree?0.6+rk*7:0.6+rk*2.5;
    D.cVol=v('cho_on',0)>.5?v('cho_vol',.7):0;
    D.cFt=[v('cho_16',0),v('cho_8',1),v('cho_4',0)];
    D.cDouble=v('cho_double',0)>.5;
    var nc=(D.cFt[0]>.5?1:0)+(D.cFt[1]>.5?1:0)+(D.cFt[2]>.5?1:0); D.cNorm=0.036/Math.sqrt(Math.max(1,nc))/(D.cDouble?1.35:1);
    D.cTune=Math.pow(2,(v('cho_tune',.5)-.5)*100/1200);
    for(var j=0;j<3;j++){ var f=D.cp.f[j]; form[j].set(f[0],f[0]/110); }
    choLP.set(D.cCut,D.cQ);
    D.phMix=v('ph_vol',.7); D.phEmph=v('ph_emph',.4)*0.88;
    D.phRate=0.05*Math.pow(2,v('ph_speed',.3)*6)*(v('ph_fast',0)>.5?3:1);
    D.trRate=v('ph_fast',0)>.5?6.6:4.2;
    D.tabP=[v('perc_phase',0)>.5,v('str_phase',0)>.5,v('ens_phase',0)>.5];
    D.modP=v('perc_mod',0)>.5; D.modE=v('ens_mod',0)>.5;
    D.dbl=v('g_double',0)>.5;
    D.touch=v('g_touch',1)>.5; D.sens=v('g_sens',.5);
    D.after=v('g_after',.4);
    D.vibRate=3+v('g_vib_rate',.5)*5; D.vibDepth=v('g_vib_depth',0);
    D.nP=v('g_noise_perc',0)>.5; D.nE=v('g_noise_ens',0)>.5; D.nPh=v('g_noise_ph',0)>.5;
    D.tune=Math.pow(2,(v('g_tune',.5)-.5)*200/1200);
    var g=v('g_vol',.75); D.master=g*g*1.6*(v('g_double',0)>.5?0.75:1);
    percF.set(D.pCut,D.pQ);
  };
  S.setParam=function(k,x){ S.p[k]=x; S.dirty=true; };
  S.setAll=function(o){ for(var k in o) S.p[k]=o[k]; S.dirty=true; };
  function addActive(n){ if(!isAct[n]){ isAct[n]=1; active.push(n); } }
  S.noteOn=function(n,ve){
    if(n<0||n>127) return;
    if(ve<=0){ S.noteOff(n); return; }
    gate[n]=1; held[n]=1;
    var lv=1; if(D.touch){ var vv=ve/127; lv=Math.pow(vv,0.3+D.sens*1.7)*0.85+0.15; }
    vel[n]=lv; pe[n]=Math.max(pe[n],1); addActive(n);
    if(gStage===0||gStage===3) gStage=1; else gStage=1; // multi-trigger like the guitar VCF driver
    eStage=1;
  };
  S.noteOff=function(n){ held[n]=0; if(!sustainPedal) gate[n]=0; };
  S.allOff=function(){ for(var j=0;j<128;j++){ gate[j]=0; held[j]=0; } };
  S.msg=function(m){
    if(!m) return;
    if(m.t==='p') S.setParam(m.k,m.v);
    else if(m.t==='all') S.setAll(m.v);
    else if(m.t==='on') S.noteOn(m.n,m.v);
    else if(m.t==='off') S.noteOff(m.n);
    else if(m.t==='pb') bend=m.v;
    else if(m.t==='mw') modWheel=m.v;
    else if(m.t==='at') after=m.v;
    else if(m.t==='sw') swell=m.v;
    else if(m.t==='sus'){ sustainPedal=m.v>.5?1:0; if(!sustainPedal) for(var j=0;j<128;j++) if(!held[j]) gate[j]=0; }
    else if(m.t==='panic'){ S.allOff(); for(var q=0;q<128;q++){pe[q]=se[q]=ee[q]=ce[q]=0;} }
  };
  var postCount=0, peak=0, aA=0, aB=0, tremG=1, honkD=0.012*sr, musD=0.007*sr, eStr=0, eSlow=0, eCho=0;
  function sclip(x){ if(x>3)return 1; if(x<-3)return -1; var x2=x*x; return x*(27+x2)/(27+9*x2); }
  S.dirty=true;
  S.process=function(outL,outR,N){
    if(S.dirty){ S.recalc(); S.dirty=false; }
    // rebuild active list
    var na=[]; for(var a=0;a<active.length;a++){ var n=active[a]; if(gate[n]||pe[n]>1e-4||se[n]>1e-4||ee[n]>1e-4||ce[n]>1e-4) na.push(n); else { isAct[n]=0; pe[n]=se[n]=ee[n]=ce[n]=0; } }
    active=na;
    var pr=D.pp, ep=D.ep, cp=D.cp;
    var bendF=Math.pow(2,bend*2/12)*D.tune;
    var vibD=(D.vibDepth+modWheel)*40/1200;
    var atB=Math.pow(2,after*D.after*2.2);
    var choirOn=D.cVol>0, percOn=D.pVol>0, strOn=D.sVol>0, ensOn=D.eVol>0;
    var phInc=TWO_PI*D.phRate/sr, trInc=TWO_PI*D.trRate/sr, vibInc=TWO_PI*D.vibRate/sr;
    var sSlowInc=TWO_PI*0.63/sr, sFastInc=TWO_PI*5.9/sr, lSlowInc=TWO_PI*0.21/sr, lFastInc=TWO_PI*4.3/sr;
    var guitarDec=ex(0.45/6.9), eDec=ex(0.6/6.9), eAttS=1/(Math.max(D.eDrvAtt,0.003)*sr);
    for(var i=0;i<N;i++){
      // control-rate work every 16 samples
      if((i&15)===0){
        var vib=Math.sin(vibLfo)*vibD;
        curMod=bendF*Math.pow(2,vib);
        for(var c=0;c<3;c++){ driftT[c]-=16; if(driftT[c]<=0){ driftT[c]=sr*(0.3+Math.random()*0.6); drift[c]=(Math.random()-.5)*0.0025; } }
        for(c=0;c<3;c++) curModC[c]=curMod*D.cTune*choirDet[c]*(1+drift[c]*(D.cDouble?1.8:1));
        // section filters that move
        if(percOn){ var gc=D.pCut*(1+pr.gtr*gEnv)*atB; percF.set(gc,D.pQ); }
        if(strOn){ strF.set(D.sCut*atB,0.6); strF2.set(D.sCut*atB*1.3,0.55); }
        if(ensOn){ ensF.set(D.eCut*ep.cut*(1+ep.env*eEnv)*atB,D.eQ); if(ep.bp) ensBP.set(ep.bpf,2.2); }
        if(choirOn){ choLP.set(D.cCut*atB,D.cQ); }
        ensStr.ctl(D.sEns,ensS,ensF2,1,1); ensSlow.ctl(1,slS,slF,1,0.6); choEns.ctl(0.55,ensS*0.8+1,ensF2*0.7,0.8,0.5);
        var lf=0.5+0.5*Math.sin(phLfo), lf2=0.5+0.5*Math.sin(phLfo+1.2);
        var tA=Math.tan(Math.PI*180*Math.pow(16,lf)/sr), tB=Math.tan(Math.PI*180*Math.pow(16,lf2)/sr);
        aA=(tA-1)/(tA+1); aB=(tB-1)/(tB+1);
        tremG=1-D.pTrem*0.45*(1+Math.sin(trLfo));
        honkD=0.012*sr+0.0016*sr*Math.sin(honkL); musD=0.007*sr+0.00045*sr*Math.sin(muL);
        // advance LFOs at control rate
        phLfo=(phLfo+phInc*16)%TWO_PI; trLfo=(trLfo+trInc*16)%TWO_PI; vibLfo=(vibLfo+vibInc*16)%TWO_PI;
        ensS=(ensS+sSlowInc*16)%TWO_PI; ensF2=(ensF2+sFastInc*16)%TWO_PI; slS=(slS+lSlowInc*16)%TWO_PI; slF=(slF+lFastInc*16)%TWO_PI;
        muL=(muL+TWO_PI*6.2*16/sr)%TWO_PI; honkL=(honkL+TWO_PI*0.37*16/sr)%TWO_PI;
      }
      // advance divide-down masters
      for(var pc=0;pc<12;pc++){
        var x=P[pc]+incTop[pc]*curMod; if(x>=256)x-=256; P[pc]=x;
        if(choirOn){ for(c=0;c<3;c++){ var y=PC[c][pc]+incTop[pc]*curModC[c]; if(y>=256)y-=256; PC[c][pc]=y; } }
      }
      // paraphonic drivers
      var anyGate=false; for(a=0;a<active.length;a++) if(gate[active[a]]){anyGate=true;break;}
      if(gStage===1){ gEnv+= (1.05-gEnv)*0.02; if(gEnv>=1){gEnv=1;gStage=2;} } else if(gStage===2){ gEnv*=guitarDec; }
      if(eStage===1){ eEnv+=eAttS; if(eEnv>=1){eEnv=1;eStage=2;} } else if(eStage===2){ eEnv=0.55+(eEnv-0.55)*eDec; if(!anyGate) eStage=3; } else if(eStage===3){ eEnv*=0.9995; if(anyGate) eStage=2; }
      var bP=0,bS=0,bE=0,bC=0, sumP=0, sumE=0;
      for(a=0;a<active.length;a++){
        var n=active[a]; var g=gate[n]; var lv=vel[n];
        // envelopes
        if(percOn){ pe[n]*= g?D.pDecC:D.pRelC; } else pe[n]=0;
        se[n]= g? se[n]+(1.25-se[n])*(1-D.sAtt) : se[n]*D.sRel; if(se[n]>1)se[n]=1;
        ee[n]= g? ee[n]+(1.25-ee[n])*(1-D.eAtt) : ee[n]*D.eRel; if(ee[n]>1)ee[n]=1;
        ce[n]= g? ce[n]+(1.25-ce[n])*(1-D.cAtt) : ce[n]*D.cRel; if(ce[n]>1)ce[n]=1;
        var nn=n, oct=D.dbl;
        // ---- percussive ----
        if(percOn&&pe[n]>1e-4){
          var e=pe[n], s=0, w=pr.w;
          for(var k=0;k<w.length;k++){ var wk=w[k], ty=wk[0], nt=nn+wk[1];
            var o= ty===0?saw(P,nt,curMod):(ty===1?sq(P,nt,curMod):pul(P,nt,curMod,0.14));
            if(oct) o+=0.6*(ty===0?saw(P,nt-12,curMod):(ty===1?sq(P,nt-12,curMod):pul(P,nt-12,curMod,0.14)));
            s+=o*wk[2]; }
          // brightness decays faster: extra 4' saw weighted by env^2
          s+=pr.br*e*saw(P,nn+12,curMod)*0.35;
          bP+=s*e*lv; sumP+=e*lv;
        }
        // ---- strings ----
        if(strOn&&se[n]>1e-4){
          var s2=0;
          if(D.sFt[0]>.5) s2+=saw(P,nn-12,curMod);
          if(D.sFt[1]>.5) s2+=saw(P,nn,curMod);
          if(D.sFt[2]>.5) s2+=saw(P,nn+12,curMod)*0.8;
          if(oct){ if(D.sFt[1]>.5) s2+=0.6*saw(P,nn-12,curMod); if(D.sFt[0]>.5) s2+=0.6*saw(P,nn-24,curMod); if(D.sFt[2]>.5) s2+=0.5*saw(P,nn,curMod); }
          bS+=s2*se[n]*lv;
        }
        // ---- ensemble ----
        if(ensOn&&ee[n]>1e-4){
          var s3=0, w3=ep.w;
          for(k=0;k<w3.length;k++){ var wq=w3[k], tq=wq[0], nq=nn+wq[1];
            var oq= tq===0?saw(P,nq,curMod):(tq===1?sq(P,nq,curMod):pul(P,nq,curMod,0.25));
            if(oct) oq+=0.6*(tq===0?saw(P,nq-12,curMod):(tq===1?sq(P,nq-12,curMod):pul(P,nq-12,curMod,0.25)));
            s3+=oq*wq[2]; }
          bE+=s3*ee[n]*lv; sumE+=ee[n]*lv;
        }
        // ---- vocal chorus: three detuned generator sets ----
        if(choirOn&&ce[n]>1e-4){
          var s4=0;
          for(var f=0;f<3;f++){ if(D.cFt[f]<.5) continue; var nc=nn+(f===0?-12:(f===2?12:0));
            s4+=saw(PC[0],nc,curModC[0])*0.85+saw(PC[2],nc,curModC[2])*0.85+pul(PC[1],nc,curModC[1],0.3)*0.9;
            if(D.cDouble){ s4+=0.5*saw(PC[0],nc-12,curModC[0])+0.5*saw(PC[2],nc-12,curModC[2]); } }
          if(oct) for(c=0;c<3;c++) s4+=0.6*saw(PC[c],nn-12,curModC[c]);
          bC+=s4*ce[n]*lv;
        }
      }
      // ---------- noise ----------
      var wn=rnd(); noiseB=noiseB*0.6+wn*0.4;
      // ---------- section buses ----------
      var sp=0, ss=0, sE=0, sC=0;
      if(percOn){
        var pin=bP*0.85; if(D.nP) pin+=noiseB*sumP*0.06;
        sp=percF.run(pin);
        if(pr.honk){ honk.write(sp); sp=0.6*sp+0.6*honk.read(honkD); }
        sp*=tremG;
        sp*=D.pVol;
      }
      if(strOn){
        strHP.run(bS*D.sNorm); var hpS=strHP.hp;
        ss=strF2.run(strF.run(hpS))*D.sVol;
      }
      if(ensOn){
        var ein=bE*0.19; if(D.nE) ein+=noiseB*sumE*0.09;
        var ef=ensF.run(ein);
        if(ep.bp){ ensBP.run(ein); ef=ef*(1-ep.bp)+ensBP.bp*ep.bp*2.2; }
        if(ep.mus){ musette.write(ef); ef=0.65*ef+0.55*musette.read(musD); }
        sE=ef*D.eVol;
      }
      if(choirOn){
        var cin=choLP.run(bC*D.cNorm);
        var fo=0; for(var fj=0;fj<3;fj++){ form[fj].run(cin); fo+=form[fj].bp*cp.f[fj][1]; }
        sC=(fo*1.6+cin*(D.cFree?0.55:0.25))*D.cVol;
      }
      // ---------- strings ensemble (fast + slow delay lines) ----------
      var L=0, R=0;
      eStr=eStr*0.9999+(ss<0?-ss:ss); if(eStr>1e-5){ ensStr.run(ss,D.sEns); L=ensStr.L; R=ensStr.R; }
      // slow delay lines for percussive/ensemble (MODULATION tabs)
      var modIn=(D.modP?sp:0)+(D.modE?sE:0);
      var mL=0, mR=0;
      eSlow=eSlow*0.9999+(modIn<0?-modIn:modIn); if(eSlow>1e-5){ ensSlow.run(modIn,1); mL=ensSlow.L-modIn*0.25; mR=ensSlow.R-modIn*0.25; }
      // ---------- phaser ----------
      var inP=(D.tabP[0]?sp:0)+(D.tabP[2]?sE:0)+(D.nPh?noiseB*0.05:0);
      var inPL=inP+(D.tabP[1]?L:0), inPR=inP+(D.tabP[1]?R:0);
      var dryL=(D.tabP[0]?0:sp)+(D.tabP[2]?0:sE)+(D.tabP[1]?0:L);
      var dryR=(D.tabP[0]?0:sp)+(D.tabP[2]?0:sE)+(D.tabP[1]?0:R);
      var yL=0, yR=0; if(D.tabP[0]||D.tabP[1]||D.tabP[2]||D.nPh){ yL=phL.run(inPL,aA,D.phEmph); yR=phR.run(inPR,aB,D.phEmph); }
      var pL=inPL*(1-D.phMix*0.5)+yL*D.phMix*0.5, pR=inPR*(1-D.phMix*0.5)+yR*D.phMix*0.5;
      // ---------- vocal chorus (own output path, never through the phaser) ----------
      var cL=0, cR=0; eCho=eCho*0.9999+(sC<0?-sC:sC); if(eCho>1e-5){ choEns.run(sC,0.55); cL=choEns.L; cR=choEns.R; }
      var oL=(dryL+pL+mL+cL)*D.master*swell, oR=(dryR+pR+mR+cR)*D.master*swell;
      // DC block + soft clip
      var hL=oL-dcxL+0.9995*dcL; dcxL=oL; dcL=hL; var hR=oR-dcxR+0.9995*dcR; dcxR=oR; dcR=hR;
      hL=sclip(hL*0.9)/0.9; hR=sclip(hR*0.9)/0.9;
      outL[i]=hL; outR[i]=hR;
      var ab=hL<0?-hL:hL; if(ab>peak)peak=ab;
      // LFO advance
    }
    postCount+=N;
    if(S.post&&postCount>sr/30){ postCount=0; S.post({t:'mon',pk:peak,ph:Math.sin(phLfo),tr:Math.sin(trLfo),vb:Math.sin(vibLfo),en:Math.sin(ensS),na:active.length}); peak=0; }
  };
}
