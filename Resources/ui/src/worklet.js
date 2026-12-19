/* WavePolyChrome DSP v2 - JS twin of Source/PolyEngine.h (keep both in sync).
   Divide-down polyphony, oscillators at 2x + 47-tap halfband decimation, 4 sections, cubic-interpolated
   delay lines, 6-stage phaser. Click-free: modulations ramped per sample, switches are smoothed gains,
   1.5 ms percussive attack, delay lines and phaser always run.
   Plain ES5 so it runs in an AudioWorklet, in a ScriptProcessor fallback and in node tests. */
function PolyDSP(sr){
  var S=this; S.sr=sr; S.post=null; S.p={};
  // XY EQ: one bell band (Simper SVF), point = drawn path replayed at every key strike
  var EQX=new Float64Array(16), EQY=new Float64Array(16), eqTime=1e9, eqX=0.5, eqY=0.5, eqMix=0, eqIc=[0,0,0,0], eqA1=0, eqA2=0, eqA3=0, eqM1=0;
  var fx=(typeof FXChain!=='undefined')?new FXChain(sr):null; // FX page (fx_dsp.js): tape echo -> reverb
  var PI=Math.PI, TWO_PI=Math.PI*2, i, j, c;
  // ---------- key state ----------
  var gate=new Uint8Array(128), held=new Uint8Array(128), isAct=new Uint8Array(128), patt=new Uint8Array(128);
  var vel=new Float64Array(128), pe=new Float64Array(128), se=new Float64Array(128), ee=new Float64Array(128), ce=new Float64Array(128);
  var active=new Int32Array(128), nActive=0, ae=new Float64Array(128), ast=new Int8Array(128); // global ADSR per key (stage 1 att, 2 dec/sus, 3 rel)
  var sustainPedal=0, bend=0, modWheel=0, after=0;
  // ---------- generators (phases run at 2x) ----------
  var rs=0x12345, seed=22222;
  function rnd01(){ rs=(Math.imul(rs,1664525)+1013904223)>>>0; return (rs>>>8)/16777216; }
  function rndPM(){ seed=(Math.imul(seed,1103515245)+12345)&0x7fffffff; return seed/1073741824-1; }
  var P=new Float64Array(12), PC0=new Float64Array(12), PC1=new Float64Array(12), PC2=new Float64Array(12);
  var incTop=new Float64Array(12);
  for(i=0;i<12;i++){ incTop[i]=440*Math.pow(2,(108+i-69)/12)/(2*sr); P[i]=rnd01()*256; PC0[i]=rnd01()*256; PC1[i]=rnd01()*256; PC2[i]=rnd01()*256; }
  var NPC=new Int32Array(160), NSC=new Float64Array(160);
  for(i=0;i<160;i++){ var n0=i-16; if(n0<12||n0>119){ NPC[i]=-1; continue; } var pc0=n0%12; NPC[i]=pc0; NSC[i]=Math.pow(2,-((108+pc0-n0)/12|0)); }
  var choirDet=[Math.pow(2,-10/1200),1,Math.pow(2,9/1200)], CHO_BW=[90,120,170], CHO_TILT=[1,1.7,2.4], CHO_FG=6.5;
  var curMod=1, cm0=1, cm1=1, cm2=1;
  function blep(t,dt){ if(t<dt){var x=t/dt;return x+x-x*x-1;} if(t>1-dt){var y=(t-1)/dt;return y*y+y+y+1;} return 0; }
  // Divide-down: a note's waveform depends only on its generator phase, so each (generator, wave, note) is generated
  // once per 16-sample chunk (32 sub-samples at 2x) in a tight loop, however many keys / footages use it.
  var BV=new Float64Array(4*5*160*32), BSt=new Int32Array(4*5*160), stamp=1, CH2=32;
  var GENS=[P,PC0,PC1,PC2];
  function blk(g,ty,n,m,len2){ // returns offset into BV
    var jj=n+16; var idx=(g*5+ty)*160+(jj<0?0:(jj>159?159:jj)); var off=idx*32;
    if(BSt[idx]===stamp) return off;
    BSt[idx]=stamp;
    var pc=(jj<0||jj>=160)?-1:NPC[jj], s2;
    if(pc<0){ for(s2=0;s2<len2;s2++) BV[off+s2]=0; return off; }
    var sc=NSC[jj], ph=GENS[g][pc]*sc, dt=incTop[pc]*m*sc, t, v, x, y;
    if(ty===0){
      for(s2=0;s2<len2;s2++){ t=ph+dt*(s2+1); t-=Math.floor(t); v=2*t-1;
        if(t<dt){ x=t/dt; v-=x+x-x*x-1; } else if(t>1-dt){ y=(t-1)/dt; v-=y*y+y+y+1; }
        BV[off+s2]=v; }
    } else {
      var pw=ty===1?0.5:(ty===2?0.14:(ty===3?0.25:0.3)), t2;
      for(s2=0;s2<len2;s2++){ t=ph+dt*(s2+1); t-=Math.floor(t); v=t<pw?1:-1;
        if(t<dt){ x=t/dt; v+=x+x-x*x-1; } else if(t>1-dt){ y=(t-1)/dt; v+=y*y+y+y+1; }
        t2=t-pw; if(t2<0)t2+=1;
        if(t2<dt){ x=t2/dt; v-=x+x-x*x-1; } else if(t2>1-dt){ y=(t2-1)/dt; v-=y*y+y+y+1; }
        BV[off+s2]=v; }
    }
    return off;
  }
  // per-chunk work arrays
  var EPa=new Float64Array(128*16), ESa=new Float64Array(128*16), EEa=new Float64Array(128*16), ECa=new Float64Array(128*16);
  var BP2=new Float64Array(32), BS2=new Float64Array(32), BE2=new Float64Array(32), BC2=new Float64Array(32), ACC=new Float64Array(32), ACC2=new Float64Array(32);
  var SUMP=new Float64Array(16), SUME=new Float64Array(16), GEa=new Float64Array(16), EEnv=new Float64Array(16);
  // ---------- filters ----------
  function SVF(){ this.ic1=0; this.ic2=0; this.k=1; this.a1=0; this.a2=0; this.a3=0; this.lp=0; this.bp=0; }
  SVF.prototype.set=function(fc,q){ if(fc<20)fc=20; if(fc>sr*0.45)fc=sr*0.45; var g=Math.tan(PI*fc/sr); this.k=1/q; this.a1=1/(1+g*(g+this.k)); this.a2=g*this.a1; this.a3=g*this.a2; };
  SVF.prototype.run=function(v0){ var v3=v0-this.ic2; var v1=this.a1*this.ic1+this.a2*v3; var v2=this.ic2+this.a2*this.ic1+this.a3*v3; this.ic1=2*v1-this.ic1; this.ic2=2*v2-this.ic2; this.lp=v2; this.bp=v1; return v2; };
  function OnePole(fc){ this.z=0; this.a=Math.exp(-TWO_PI*fc/sr); }
  OnePole.prototype.run=function(x){ this.z=x+(this.z-x)*this.a; return this.z; };
  // ---------- delay line, cubic (Hermite) read ----------
  var DSIZE=8192, DM=DSIZE-1;
  function Delay(){ this.b=new Float32Array(DSIZE); this.w=0; }
  Delay.prototype.write=function(x){ this.b[this.w]=x; this.w=(this.w+1)&DM; };
  Delay.prototype.read=function(d){ var b=this.b, r=this.w-1-d, i0=Math.floor(r), f=r-i0;
    var xm1=b[(i0-1)&DM], x0=b[i0&DM], x1=b[(i0+1)&DM], x2=b[(i0+2)&DM];
    var c1=0.5*(x1-xm1), c2=xm1-2.5*x0+2*x1-0.5*x2, c3=0.5*(x2-xm1)+1.5*(x0-x1);
    return ((c3*f+c2)*f+c1)*f+x0; };
  // ---------- 47-tap halfband decimator (2x -> 1x) ----------
  var HB=[0.316662350216,-0.10124380128,0.0558476697146,-0.0350925691313,0.0229213468772,-0.0149720534942,
          0.00956558679486,-0.00586633996177,0.00339305781427,-0.00180075410402,0.000844199816297,-0.000343387433617];
  function Decim2(){ this.x=new Float64Array(64); this.p=0; }
  Decim2.prototype.run=function(a,b){ var x=this.x, p=this.p; x[p&63]=a; x[(p+1)&63]=b; p+=2; this.p=p;
    var c=p-1-23, y=0.5*x[c&63];
    for(var k=0;k<12;k++){ var o=2*k+1; y+=HB[k]*(x[(c-o)&63]+x[(c+o)&63]); }
    return y; };
  // ---------- ensemble (slow + fast delay lines), delay targets every 16 samples, ramped per sample ----------
  function Ensemble(){ this.d=new Delay(); this.lp=[new OnePole(7500),new OnePole(7500),new OnePole(7500)]; this.L=0; this.R=0; this.t=new Float64Array(3); this.st=new Float64Array(3); this.started=false; }
  Ensemble.prototype.ctl=function(depth,ps,pf,slowAmt,fastAmt){
    var base=0.0055*sr, sd=0.0019*sr*slowAmt*depth, fd=0.00028*sr*fastAmt*depth;
    for(var q=0;q<3;q++){ var o=q*2.0943951; var tg=base+sd*Math.sin(ps+o)+fd*Math.sin(pf+o); if(!this.started) this.t[q]=tg; this.st[q]=(tg-this.t[q])/16; }
    this.started=true; };
  Ensemble.prototype.run=function(x,depth){
    var t=this.t, st=this.st, d=this.d, lp=this.lp; d.write(x);
    t[0]+=st[0]; t[1]+=st[1]; t[2]+=st[2];
    var t0=lp[0].run(d.read(t[0])), t1=lp[1].run(d.read(t[1])), t2=lp[2].run(d.read(t[2]));
    var dry=1-depth*0.75;
    this.L=x*dry+(t0+0.5*t1)*depth*0.8; this.R=x*dry+(t2+0.5*t1)*depth*0.8; };
  function Phaser(){ this.z=new Float64Array(8); this.fb=0; }
  Phaser.prototype.run=function(x,a,emph){ var z=this.z, y=x+this.fb*emph;
    for(var q=0;q<8;q++){ var o=a*y+z[q]; z[q]=y-a*o; y=o; }
    this.fb=y; return y; };
  // ---------- voices ----------
  var PERC=[
    {w:[[0,0,.55],[1,12,.25],[0,-12,.18]], dec:2.8, cut:2600, q:.75, br:.55, gtr:0, honk:0},
    {w:[[1,0,.45],[0,12,.38],[2,0,.3]], dec:1.5, cut:6500, q:1.6, br:.9, gtr:0, honk:0},
    {w:[[0,0,.55],[1,12,.25],[0,-12,.18]], dec:2.4, cut:3000, q:.8, br:.6, gtr:0, honk:1},
    {w:[[2,0,.7],[0,12,.2]], dec:1.0, cut:2300, q:3.2, br:.6, gtr:0, honk:0},
    {w:[[1,0,.5],[0,0,.4]], dec:2.2, cut:850, q:4.2, br:.2, gtr:3.2, honk:0},
    {w:[[0,0,.6],[1,0,.2]], dec:1.3, cut:1300, q:1.1, br:.3, gtr:1.4, honk:0},
    {w:[[0,0,.5],[1,12,.3],[0,-12,.2]], dec:1, cut:2000, q:1, br:.4, gtr:0, honk:0}
  ];
  var ENS=[
    {w:[[0,0,.6],[0,-12,.4]], cut:1.0, env:3.0, bp:0, bpf:0, mus:0},
    {w:[[1,0,.5],[2,12,.3]], cut:1.3, env:.6, bp:.7, bpf:1350, mus:0},
    {w:[[1,0,.5],[1,12,.35],[0,-12,.15]], cut:1.6, env:.3, bp:.6, bpf:1800, mus:1}
  ];
  var CHO=[
    {f:[[650,1],[1080,.6],[2650,.35]], lp:1.0},   // Chorus I: 'aah' (male choir)
    {f:[[400,1],[800,.5],[2600,.22]], lp:1.0},    // Chorus II: 'ooh'
    {f:[[420,1],[2150,.65],[2950,.5]], lp:1.0},   // Chorus III: 'eeh' (female choir)
    {f:[[600,.5],[1100,.35],[2500,.2]], lp:1.0}   // Free: vowel only hinted, the filter does the rest
  ];
  // ---------- processing state ----------
  var percF=new SVF(), strF=new SVF(), strF2=new SVF(), ensF=new SVF(), ensBP=new SVF(), choLP=new SVF(), form=[new SVF(),new SVF(),new SVF()];
  var strHPz=0, strHPa=1-Math.exp(-TWO_PI*110/sr);
  var decP=new Decim2(), decS=new Decim2(), decE=new Decim2(), decC=new Decim2();
  var ensStr=new Ensemble(), ensSlow=new Ensemble(), choEns=new Ensemble();
  var honk=new Delay(), musette=new Delay(), phL=new Phaser(), phR=new Phaser();
  var MASTER_GAIN=0.8, PH_F0=120, PH_SPAN=64; // phaser sweep 120 Hz .. 7.7 kHz (6 octaves)
  // smoothed gains: [value, target]
  var sm={pVol:[0,0],sVol:[0,0],eVol:[0,0],cVol:[0,0],tabP:[0,0],tabS:[0,0],tabE:[0,0],modP:[0,0],modE:[0,0],nPh:[0,0],phMix:[0,0],master:[0,0],ens:[0,0],trem:[0,0],swell:[1,1]};
  var smA=1-Math.exp(-1/(0.012*sr)), pAttC=1-Math.exp(-1/(0.0015*sr));
  var dcL=0, dcR=0, dcxL=0, dcxR=0;
  // spatial width: M/S + a mono-compatible decorrelated side (two allpasses on the mid)
  var spB1=new Float64Array(4096), spB2=new Float64Array(4096), spW=0, spSd=1, spDc=0, spD1=Math.round(331*sr/48000), spD2=Math.round(557*sr/48000);
  var gEnv=0, eEnv=0, gStage=0, eStage=0;
  var phLfo=0, trLfo=0, vibLfo=0, ensS=0, ensF2=0, slS=0, slF=0, muL=0, honkL=0, choS=1, choF=0; // choS/choF: own phases of the choir ensemble (a scaled copy of ensS jumped at each wrap = click)
  var drift=[0,0,0], driftTg=[0,0,0], driftT=[0,0,0];
  var noiseB=0, aA=0, aB=0, daA=0, daB=0, tremG=1, tremSt=0, honkD=0.012*sr, musD=0.007*sr, honkSt=0, musSt=0;
  var ctlCount=0;
  var D={cFw:[0,0,0]};
  function ex(t){ return Math.exp(-1/(Math.max(t,0.0005)*sr)); }
  // per-panel LFOs: offsets on one knob of their panel (S.m overrides S.p while modulated)
  var LFO_T={perc:['perc_vol','perc_decay','perc_bril','perc_emph','perc_trem'],
             str:['str_att','str_rel','str_bril','str_vol','str_ens'],
             ens:['ens_att','ens_sus','ens_bril','ens_emph','ens_vol'],
             cho:['cho_att','cho_sus','cho_cut','cho_res','cho_tune','cho_vol'],
             ph:['ph_speed','ph_vol','ph_emph'],
             g:['g_sens','g_after','g_vib_rate','g_vib_depth','g_tune','g_vol','g_space']};
  var LFO_PANELS=['perc','str','ens','cho','ph','g'], lfoPh=new Float64Array(6), lfoTgt=['','','','','',''], lfoWas=false;
  S.m={}; S.lfoPh=lfoPh;
  function v(k,d){ var x=S.m[k]; if(x===undefined) x=S.p[k]; return x===undefined?d:+x; }
  // called at control rate (every 16 samples): advance the LFOs, write the modulated values, return true if any is active
  function runLfos(n){
    var any=false;
    for(var q=0;q<6;q++){
      var pn=LFO_PANELS[q], rate=S.p[pn+'_lfo_rate'], depth=S.p[pn+'_lfo_depth'], dest=Math.round(+(S.p[pn+'_lfo_dest']||0));
      rate=rate===undefined?.4:+rate; depth=depth===undefined?.5:+depth;
      lfoPh[q]=(lfoPh[q]+TWO_PI*0.05*Math.pow(2,rate*8.64)*n/sr)%TWO_PI;
      var tg=(dest>0&&dest<=LFO_T[pn].length)?LFO_T[pn][dest-1]:'';
      if(lfoTgt[q]&&lfoTgt[q]!==tg) S.m[lfoTgt[q]]=undefined;
      lfoTgt[q]=tg;
      if(tg&&depth>0){ var base=S.p[tg]; base=base===undefined?0.5:+base; var x=base+depth*0.5*Math.sin(lfoPh[q]); S.m[tg]=x<0?0:(x>1?1:x); any=true; }
      else if(tg) S.m[tg]=undefined;
    }
    return any;
  }
  function bb(k,d){ return v(k,d)>.5; }
  S.recalc=function(){
    var pp=Math.min(6,Math.max(0,Math.round(v('perc_preset',0)))), pr=PERC[pp], free=pp===6;
    D.pp=pp; D.pFree=free;
    var dk=v('perc_decay',.5), bk=v('perc_bril',.5), qk=v('perc_emph',.3);
    D.pDec=free?0.1*Math.pow(2,dk*6):pr.dec*Math.pow(2,(dk-.5)*3);
    D.pCut=free?150*Math.pow(2,bk*7):pr.cut*Math.pow(2,(bk-.5)*4);
    D.pQ=free?0.5+qk*9:Math.max(.5,pr.q*(0.4+1.2*qk));
    D.pDecC=ex(D.pDec/6.9); D.pRelC=ex(bb('perc_sus',0)?D.pDec/4:0.12/6.9);
    D.pOn=bb('perc_on',0); sm.pVol[1]=D.pOn?v('perc_vol',.7):0;
    sm.trem[1]=v('perc_trem',0);
    D.sAtt=ex(0.003*Math.pow(2,v('str_att',.25)*10)/2.2); D.sRel=ex(0.02*Math.pow(2,v('str_rel',.4)*8)/6.9);
    D.sCut=300*Math.pow(2,v('str_bril',.6)*6);
    D.sOn=bb('str_on',1); sm.sVol[1]=D.sOn?v('str_vol',.7):0;
    D.sF0=bb('str_16',0); D.sF1=bb('str_8',1); D.sF2=bb('str_4',0);
    sm.ens[1]=v('str_ens',.6);
    var nf=(D.sF0?1:0)+(D.sF1?1:0)+(D.sF2?1:0); D.sNorm=0.17/Math.sqrt(Math.max(1,nf));
    D.ep=Math.min(2,Math.max(0,Math.round(v('ens_preset',0))));
    var ea=0.003*Math.pow(2,v('ens_att',.2)*10);
    D.eAtt=ex(ea/2.2); D.eRel=ex(0.02*Math.pow(2,v('ens_sus',.35)*8)/6.9); D.eDrvAtt=ea;
    D.eCut=200*Math.pow(2,v('ens_bril',.55)*6.5); D.eQ=0.6+v('ens_emph',.3)*8;
    D.eOn=bb('ens_on',0); sm.eVol[1]=D.eOn?v('ens_vol',.6):0;
    D.cp=Math.min(3,Math.max(0,Math.round(v('cho_preset',0)))); D.cFree=D.cp===3;
    var cv=CHO[D.cp];
    D.cAtt=ex(0.01*Math.pow(2,v('cho_att',.35)*8)/2.2); D.cRel=ex(0.05*Math.pow(2,v('cho_sus',.5)*7)/6.9);
    var ck=v('cho_cut',.6), rk=v('cho_res',.3);
    D.cCut=250*Math.pow(2,ck*6); D.cQ=0.55+rk*5.5;   // post-formant low-pass: 250 Hz .. 16 kHz, resonance up to Q 6
    D.aOn=bb('adsr_on',0); D.aAtt=1/Math.max(1,0.002*Math.pow(2,v('adsr_att',0)*11)*sr); D.aDec=ex(0.02*Math.pow(2,v('adsr_dec',.45)*8)/4.6); D.aSus=v('adsr_sus',1); D.aRel=ex(0.02*Math.pow(2,v('adsr_rel',.3)*8.5)/6.9);
    D.cOn=bb('cho_on',0); sm.cVol[1]=D.cOn?v('cho_vol',.7):0;
    D.cF0=bb('cho_16',0); D.cF1=bb('cho_8',1); D.cF2=bb('cho_4',0);
    D.cDouble=bb('cho_double',0);
    var nc=(D.cF0?1:0)+(D.cF1?1:0)+(D.cF2?1:0); D.cNorm=0.036/Math.sqrt(Math.max(1,nc))/(D.cDouble?1.35:1);
    D.cTune=Math.pow(2,(v('cho_tune',.5)-.5)*100/1200);
    for(var q=0;q<3;q++){ var fq=cv.f[q][0]; form[q].set(fq,fq/CHO_BW[q]); D.cFw[q]=cv.f[q][1]*CHO_TILT[q]*CHO_BW[q]/fq; }
    sm.phMix[1]=v('ph_vol',.7); D.phEmph=v('ph_emph',.4)*0.88;
    D.phRate=0.08*Math.pow(2,v('ph_speed',.3)*6)*(bb('ph_fast',0)?3:1);
    if(fx) fx.set(v);
    D.space=v('g_space',.5);
    D.eqOn=bb('eq_on',0); D.eqT=0.1*Math.pow(2,v('eq_time',.5)*6.3); D.eqQ=0.4*Math.pow(25,v('eq_q',.45)); D.eqLoop=bb('eq_loop',0);
    for(var ep_=0;ep_<16;ep_++){ EQX[ep_]=v('eq_p'+ep_+'x',+(0.15+0.7*ep_/15).toFixed(3)); EQY[ep_]=v('eq_p'+ep_+'y',+(0.5+0.38*Math.sin(Math.PI*ep_/15)).toFixed(3)); }
    D.trRate=bb('ph_fast',0)?6.6:4.2;
    sm.tabP[1]=bb('perc_phase',0)?1:0; sm.tabS[1]=bb('str_phase',0)?1:0; sm.tabE[1]=bb('ens_phase',0)?1:0;
    sm.modP[1]=bb('perc_mod',0)?1:0; sm.modE[1]=bb('ens_mod',0)?1:0;
    D.dbl=bb('g_double',0);
    D.touch=bb('g_touch',1); D.sens=v('g_sens',.5); D.after=v('g_after',.4);
    D.vibRate=3+v('g_vib_rate',.5)*5; D.vibDepth=v('g_vib_depth',0);
    D.nP=bb('g_noise_perc',0); D.nE=bb('g_noise_ens',0); sm.nPh[1]=bb('g_noise_ph',0)?1:0;
    D.tune=Math.pow(2,(v('g_tune',.5)-.5)*200/1200);
    var g=v('g_vol',.75); sm.master[1]=g*g*MASTER_GAIN*(D.dbl?0.75:1);
  };
  var first=true;
  S.setParam=function(k,x){ S.p[k]=x; S.dirty=true; };
  S.setAll=function(o){ for(var k in o) S.p[k]=o[k]; S.dirty=true; };
  function addActive(n){ if(!isAct[n]){ isAct[n]=1; active[nActive++]=n; } }
  S.noteOn=function(n,ve){
    if(n<0||n>127) return;
    if(ve<=0){ S.noteOff(n); return; }
    if(S.dirty){ S.recalc(); S.dirty=false; }
    gate[n]=1; held[n]=1; eqTime=0;
    var lv=1; if(D.touch){ lv=Math.pow(ve/127,0.3+D.sens*1.7)*0.85+0.15; }
    vel[n]=lv; patt[n]=1; ast[n]=1; addActive(n);
    gStage=1; eStage=1;
  };
  S.noteOff=function(n){ if(n<0||n>127) return; held[n]=0; if(!sustainPedal) gate[n]=0; };
  S.allOff=function(){ for(var q=0;q<128;q++){ gate[q]=0; held[q]=0; } sustainPedal=0; };
  S.msg=function(m){
    if(!m) return;
    if(m.t==='p') S.setParam(m.k,m.v);
    else if(m.t==='all') S.setAll(m.v);
    else if(m.t==='on') S.noteOn(m.n,m.v);
    else if(m.t==='off') S.noteOff(m.n);
    else if(m.t==='pb') bend=m.v;
    else if(m.t==='mw') modWheel=m.v;
    else if(m.t==='at') after=m.v;
    else if(m.t==='sw') sm.swell[1]=m.v;
    else if(m.t==='sus'){ sustainPedal=m.v>.5?1:0; if(!sustainPedal) for(var q=0;q<128;q++) if(!held[q]) gate[q]=0; }
    else if(m.t==='panic'){ S.allOff(); for(var r=0;r<128;r++){ pe[r]=se[r]=ee[r]=ce[r]=0; isAct[r]=0; patt[r]=0; ae[r]=0; ast[r]=0; } nActive=0; gEnv=eEnv=0; gStage=eStage=0; }
  };
  var postCount=0, peak=0, sqL=0, sqR=0, pkL=0, pkR=0, nMon=0;
  S.dirty=true;
  S.process=function(outL,outR,N){
    if(S.dirty){ S.recalc(); S.dirty=false; if(first){ first=false; for(var key in sm) sm[key][0]=sm[key][1]; } }
    var na=0, a, n;
    for(a=0;a<nActive;a++){ n=active[a]; if(gate[n]||patt[n]||pe[n]>1e-4||se[n]>1e-4||ee[n]>1e-4||ce[n]>1e-4) active[na++]=n; else { isAct[n]=0; pe[n]=se[n]=ee[n]=ce[n]=0; ae[n]=0; ast[n]=0; } }
    nActive=na;
    var pr=PERC[D.pp], ep=ENS[D.ep], cp=CHO[D.cp];
    var bendF=Math.pow(2,bend*2/12)*D.tune;
    var vibD=(D.vibDepth+modWheel)*40/1200;
    var atB=Math.pow(2,after*D.after*2.2);
    var percOn=D.pOn||sm.pVol[0]>1e-5, strOn=D.sOn||sm.sVol[0]>1e-5, ensOn=D.eOn||sm.eVol[0]>1e-5, choirOn=D.cOn||sm.cVol[0]>1e-5;
    var phInc=TWO_PI*D.phRate/sr, trInc=TWO_PI*D.trRate/sr, vibInc=TWO_PI*D.vibRate/sr;
    var sSlowInc=TWO_PI*0.63/sr, sFastInc=TWO_PI*5.9/sr, lSlowInc=TWO_PI*0.21/sr, lFastInc=TWO_PI*4.3/sr;
    var guitarDec=ex(0.45/6.9), eDec=ex(0.6/6.9), eAttS=1/(Math.max(D.eDrvAtt,0.003)*sr);
    var oct=D.dbl, sF0=D.sF0, sF1=D.sF1, sF2=D.sF2, cF=[D.cF0,D.cF1,D.cF2], cDbl=D.cDouble;
    var pw=pr.w, pnw=pw.length, ew=ep.w, enw=ew.length;
    var smP=sm.pVol, smS=sm.sVol, smE=sm.eVol, smC=sm.cVol, smTP=sm.tabP, smTS=sm.tabS, smTE=sm.tabE, smMP=sm.modP, smME=sm.modE, smN=sm.nPh, smPM=sm.phMix, smM=sm.master, smEn=sm.ens, smTr=sm.trem, smSw=sm.swell;
    var anyGate=false; for(a=0;a<nActive;a++) if(gate[active[a]]){anyGate=true;break;}
    var i=0;
    while(i<N){
      var cc0=ctlCount, len=16-(cc0&15); if(len>N-i) len=N-i; var len2=len*2, k, s2, q;
      if((cc0&15)===0){
        var lfoOn=runLfos(16); if(lfoOn||lfoWas){ S.recalc(); pr=PERC[D.pp]; ep=ENS[D.ep]; cp=CHO[D.cp]; pw=pr.w; pnw=pw.length; ew=ep.w; enw=ew.length; } lfoWas=lfoOn;
        curMod=bendF*Math.pow(2,Math.sin(vibLfo)*vibD);
        for(c=0;c<3;c++){ driftT[c]-=16; if(driftT[c]<=0){ driftT[c]=sr*(0.4+rnd01()*0.8); driftTg[c]=(rnd01()-.5)*0.0025; } drift[c]+=(driftTg[c]-drift[c])*0.004; }
        var dm=D.cDouble?1.8:1;
        cm0=curMod*D.cTune*choirDet[0]*(1+drift[0]*dm); cm1=curMod*D.cTune*choirDet[1]*(1+drift[1]*dm); cm2=curMod*D.cTune*choirDet[2]*(1+drift[2]*dm);
        if(strOn){ strF.set(D.sCut*atB,0.6); strF2.set(D.sCut*atB*1.3,0.55); }
        if(choirOn) choLP.set(D.cCut*atB,D.cQ);
        if(ensOn&&ep.bp>0) ensBP.set(ep.bpf,2.2);
        ensStr.ctl(smEn[0],ensS,ensF2,1,1); ensSlow.ctl(1,slS,slF,1,0.6); choEns.ctl(0.9,choS,choF,1.2,0.6);
        var lf=0.5+0.5*Math.sin(phLfo+phInc*16), lf2=0.5+0.5*Math.sin(phLfo+phInc*16+1.5708);
        var tA=Math.tan(PI*Math.min(0.45*sr,PH_F0*Math.pow(PH_SPAN,lf))/sr), tB=Math.tan(PI*Math.min(0.45*sr,PH_F0*Math.pow(PH_SPAN,lf2))/sr);
        daA=((tA-1)/(tA+1)-aA)/16; daB=((tB-1)/(tB+1)-aB)/16;
        tremSt=((1-smTr[0]*0.45*(1+Math.sin(trLfo+trInc*16)))-tremG)/16;
        honkSt=((0.012*sr+0.0016*sr*Math.sin(honkL+TWO_PI*0.37*16/sr))-honkD)/16;
        musSt=((0.007*sr+0.00045*sr*Math.sin(muL+TWO_PI*6.2*16/sr))-musD)/16;
        // XY EQ point: position on the path, smoothed, then bell coefficients for the next 16 samples
        eqMix+=((D.eqOn?1:0)-eqMix)*0.08;
        if(eqMix>1e-4){
          eqTime+=16/sr; var eu=eqTime/D.eqT; if(D.eqLoop&&anyGate) eu=eu-Math.floor(eu); else if(eu>1) eu=1;
          var es=eu*15, ei=Math.min(14,Math.floor(es)), ef=es-ei, tx=EQX[ei]+(EQX[ei+1]-EQX[ei])*ef, ty=EQY[ei]+(EQY[ei+1]-EQY[ei])*ef;
          eqX+=(tx-eqX)*0.08; eqY+=(ty-eqY)*0.08;
          var eA=Math.pow(10,(eqY-0.5)*36*eqMix/40), eg=Math.tan(PI*Math.min(0.45*sr,40*Math.pow(400,eqX))/sr), ek=1/(D.eqQ*eA);
          eqA1=1/(1+eg*(eg+ek)); eqA2=eg*eqA1; eqA3=eg*eqA2; eqM1=ek*(eA*eA-1);
        } else { eqM1=0; eqIc[0]=eqIc[1]=eqIc[2]=eqIc[3]=0; }
        phLfo=(phLfo+phInc*16)%TWO_PI; trLfo=(trLfo+trInc*16)%TWO_PI; vibLfo=(vibLfo+vibInc*16)%TWO_PI;
        ensS=(ensS+sSlowInc*16)%TWO_PI; ensF2=(ensF2+sFastInc*16)%TWO_PI; choS=(choS+0.8*sSlowInc*16)%TWO_PI; choF=(choF+0.7*sFastInc*16)%TWO_PI; slS=(slS+lSlowInc*16)%TWO_PI; slF=(slF+lFastInc*16)%TWO_PI;
        muL=(muL+TWO_PI*6.2*16/sr)%TWO_PI; honkL=(honkL+TWO_PI*0.37*16/sr)%TWO_PI;
      }
      // ---- per-sample control: drivers and per-key envelopes for this chunk ----
      for(k=0;k<len;k++){
        if(gStage===1){ gEnv+=(1.05-gEnv)*0.02; if(gEnv>=1){gEnv=1;gStage=2;} } else if(gStage===2) gEnv*=guitarDec;
        if(eStage===1){ eEnv+=eAttS; if(eEnv>=1){eEnv=1;eStage=2;} } else if(eStage===2){ eEnv=0.55+(eEnv-0.55)*eDec; if(!anyGate) eStage=3; } else if(eStage===3){ eEnv*=0.9995; if(anyGate) eStage=2; }
        GEa[k]=gEnv; EEnv[k]=eEnv;
        var sp0=0, se0=0;
        for(a=0;a<nActive;a++){
          n=active[a]; var g=gate[n], o16=a*16+k;
          if(ast[n]===1){ ae[n]+=D.aAtt; if(ae[n]>=1){ ae[n]=1; ast[n]=2; } } else if(ast[n]===2) ae[n]=D.aSus+(ae[n]-D.aSus)*D.aDec; else ae[n]*=D.aRel;
          if(!g&&(ast[n]===1||ast[n]===2)) ast[n]=3;
          var G=D.aOn?ae[n]:1, gs=D.aOn?(g||ae[n]>1e-4):g;
          if(percOn){ if(patt[n]){ pe[n]+=(1.02-pe[n])*pAttC; if(pe[n]>=1){ pe[n]=1; patt[n]=0; } } else pe[n]*=g?D.pDecC:D.pRelC; }
          else { pe[n]=0; patt[n]=0; }
          se[n]=gs?se[n]+(1.25-se[n])*(1-D.sAtt):se[n]*D.sRel; if(se[n]>1)se[n]=1;
          ee[n]=gs?ee[n]+(1.25-ee[n])*(1-D.eAtt):ee[n]*D.eRel; if(ee[n]>1)ee[n]=1;
          ce[n]=gs?ce[n]+(1.25-ce[n])*(1-D.cAtt):ce[n]*D.cRel; if(ce[n]>1)ce[n]=1;
          EPa[o16]=pe[n]*G; ESa[o16]=se[n]*G; EEa[o16]=ee[n]*G; ECa[o16]=ce[n]*G;
          sp0+=pe[n]*G*vel[n]; se0+=ee[n]*G*vel[n];
        }
        SUMP[k]=sp0; SUME[k]=se0;
      }
      // ---- oscillators: one 2x block per distinct note, weighted by the key envelopes ----
      stamp++;
      for(s2=0;s2<len2;s2++){ BP2[s2]=0; BS2[s2]=0; BE2[s2]=0; BC2[s2]=0; }
      for(a=0;a<nActive;a++){
        n=active[a]; var lv=vel[n], ob=a*16, mx, off, gn, q2;
        if(percOn){
          mx=0; for(k=0;k<len;k++) if(EPa[ob+k]>mx) mx=EPa[ob+k];
          if(mx>1e-4){
            for(s2=0;s2<len2;s2++) ACC[s2]=0;
            for(q=0;q<pnw;q++){ var wk=pw[q], gk=wk[2]; off=blk(0,wk[0],n+wk[1],curMod,len2); for(s2=0;s2<len2;s2++) ACC[s2]+=gk*BV[off+s2];
              if(oct){ off=blk(0,wk[0],n+wk[1]-12,curMod,len2); gn=0.6*gk; for(s2=0;s2<len2;s2++) ACC[s2]+=gn*BV[off+s2]; } }
            off=blk(0,0,n+12,curMod,len2); var brc=pr.br*0.35;
            for(s2=0;s2<len2;s2++){ var e=EPa[ob+(s2>>1)]; BP2[s2]+=(ACC[s2]+brc*e*BV[off+s2])*e*lv; }
          }
        }
        if(strOn){
          mx=0; for(k=0;k<len;k++) if(ESa[ob+k]>mx) mx=ESa[ob+k];
          if(mx>1e-4){
            for(s2=0;s2<len2;s2++) ACC[s2]=0;
            if(sF0){ off=blk(0,0,n-12,curMod,len2); for(s2=0;s2<len2;s2++) ACC[s2]+=BV[off+s2]; }
            if(sF1){ off=blk(0,0,n,curMod,len2); for(s2=0;s2<len2;s2++) ACC[s2]+=BV[off+s2]; }
            if(sF2){ off=blk(0,0,n+12,curMod,len2); for(s2=0;s2<len2;s2++) ACC[s2]+=0.8*BV[off+s2]; }
            if(oct){ if(sF1){ off=blk(0,0,n-12,curMod,len2); for(s2=0;s2<len2;s2++) ACC[s2]+=0.6*BV[off+s2]; }
                     if(sF0){ off=blk(0,0,n-24,curMod,len2); for(s2=0;s2<len2;s2++) ACC[s2]+=0.6*BV[off+s2]; }
                     if(sF2){ off=blk(0,0,n,curMod,len2); for(s2=0;s2<len2;s2++) ACC[s2]+=0.5*BV[off+s2]; } }
            for(s2=0;s2<len2;s2++) BS2[s2]+=ACC[s2]*ESa[ob+(s2>>1)]*lv;
          }
        }
        if(ensOn){
          mx=0; for(k=0;k<len;k++) if(EEa[ob+k]>mx) mx=EEa[ob+k];
          if(mx>1e-4){
            for(s2=0;s2<len2;s2++) ACC[s2]=0;
            for(q=0;q<enw;q++){ var wq=ew[q], tyq=wq[0]===2?3:wq[0], gq=wq[2]; off=blk(0,tyq,n+wq[1],curMod,len2); for(s2=0;s2<len2;s2++) ACC[s2]+=gq*BV[off+s2];
              if(oct){ off=blk(0,tyq,n+wq[1]-12,curMod,len2); gn=0.6*gq; for(s2=0;s2<len2;s2++) ACC[s2]+=gn*BV[off+s2]; } }
            for(s2=0;s2<len2;s2++) BE2[s2]+=ACC[s2]*EEa[ob+(s2>>1)]*lv;
          }
        }
        if(choirOn){
          mx=0; for(k=0;k<len;k++) if(ECa[ob+k]>mx) mx=ECa[ob+k];
          if(mx>1e-4){
            for(s2=0;s2<len2;s2++) ACC[s2]=0;
            for(var f=0;f<3;f++){ if(!cF[f]) continue; var nc2=n+(f===0?-12:(f===2?12:0)), o0=blk(1,0,nc2,cm0,len2), o2=blk(3,0,nc2,cm2,len2), o1=blk(2,4,nc2,cm1,len2);
              for(s2=0;s2<len2;s2++) ACC[s2]+=0.85*(BV[o0+s2]+BV[o2+s2])+0.9*BV[o1+s2];
              if(cDbl){ o0=blk(1,0,nc2-12,cm0,len2); o2=blk(3,0,nc2-12,cm2,len2); for(s2=0;s2<len2;s2++) ACC[s2]+=0.5*(BV[o0+s2]+BV[o2+s2]); } }
            if(oct){ var q0=blk(1,0,n-12,cm0,len2), q1=blk(2,0,n-12,cm1,len2); q2=blk(3,0,n-12,cm2,len2); for(s2=0;s2<len2;s2++) ACC[s2]+=0.6*(BV[q0+s2]+BV[q1+s2]+BV[q2+s2]); }
            for(s2=0;s2<len2;s2++) BC2[s2]+=ACC[s2]*ECa[ob+(s2>>1)]*lv;
          }
        }
      }
      // advance the divide-down masters by the chunk
      for(var pc=0;pc<12;pc++){
        var it=incTop[pc]*len2;
        P[pc]=(P[pc]+it*curMod)%256;
        if(choirOn){ PC0[pc]=(PC0[pc]+it*cm0)%256; PC1[pc]=(PC1[pc]+it*cm1)%256; PC2[pc]=(PC2[pc]+it*cm2)%256; }
      }
      // ---- per output sample: decimation, section buses, delay lines, phaser, output ----
      for(k=0;k<len;k++){
        var cc=cc0+k, io=i+k;
        var gP=(smP[0]+=(smP[1]-smP[0])*smA), gS=(smS[0]+=(smS[1]-smS[0])*smA), gE=(smE[0]+=(smE[1]-smE[0])*smA), gC=(smC[0]+=(smC[1]-smC[0])*smA);
        var tP=(smTP[0]+=(smTP[1]-smTP[0])*smA), tS=(smTS[0]+=(smTS[1]-smTS[0])*smA), tE=(smTE[0]+=(smTE[1]-smTE[0])*smA);
        var mP=(smMP[0]+=(smMP[1]-smMP[0])*smA), mE=(smME[0]+=(smME[1]-smME[0])*smA), nzP=(smN[0]+=(smN[1]-smN[0])*smA);
        var phMix=(smPM[0]+=(smPM[1]-smPM[0])*smA), master=(smM[0]+=(smM[1]-smM[0])*smA)*(smSw[0]+=(smSw[1]-smSw[0])*smA);
        smEn[0]+=(smEn[1]-smEn[0])*smA; smTr[0]+=(smTr[1]-smTr[0])*smA;
        aA+=daA; aB+=daB; tremG+=tremSt; honkD+=honkSt; musD+=musSt;
        if((cc&1)===0){
          if(percOn) percF.set(D.pCut*(1+pr.gtr*GEa[k])*atB,D.pQ);
          if(ensOn) ensF.set(D.eCut*ep.cut*(1+ep.env*EEnv[k])*atB,D.eQ);
        }
        var dP=decP.run(BP2[2*k],BP2[2*k+1]), dS=decS.run(BS2[2*k],BS2[2*k+1]), dE=decE.run(BE2[2*k],BE2[2*k+1]), dC=decC.run(BC2[2*k],BC2[2*k+1]);
        noiseB=noiseB*0.6+rndPM()*0.4;
        var pin=dP*0.5; if(D.nP) pin+=noiseB*SUMP[k]*0.06;
        var sp=percF.run(pin); honk.write(sp);
        if(pr.honk) sp=0.6*sp+0.6*honk.read(honkD);
        sp*=tremG*gP;
        var h=dS*D.sNorm-strHPz; strHPz+=h*strHPa; var ss=strF2.run(strF.run(h))*gS;
        var ein=dE*0.19; if(D.nE) ein+=noiseB*SUME[k]*0.09;
        var ef=ensF.run(ein);
        if(ep.bp>0){ ensBP.run(ein); ef=ef*(1-ep.bp)+ensBP.bp*ep.bp*2.2; }
        musette.write(ef); if(ep.mus) ef=0.65*ef+0.55*musette.read(musD);
        var sE=ef*gE;
        var cin=dC*D.cNorm, fo=0;
        for(var fj=0;fj<3;fj++){ form[fj].run(cin); fo+=form[fj].bp*D.cFw[fj]; }
        var sC=choLP.run(fo*CHO_FG+cin*(D.cFree?1.8:0.3))*gC;
        ensStr.run(ss,smEn[0]); var L=ensStr.L, R=ensStr.R;
        var modIn=sp*mP+sE*mE; ensSlow.run(modIn,1);
        var mL=ensSlow.L-modIn*0.25, mR=ensSlow.R-modIn*0.25;
        var nz=noiseB*0.05*nzP;
        var inPL=sp*tP+sE*tE+L*tS+nz, inPR=sp*tP+sE*tE+R*tS+nz;
        var dryL=sp*(1-tP)+sE*(1-tE)+L*(1-tS), dryR=sp*(1-tP)+sE*(1-tE)+R*(1-tS);
        var yL=phL.run(inPL,aA,D.phEmph), yR=phR.run(inPR,aB,D.phEmph);
        var phW=0.5*(phMix<0.6?phMix/0.6:1), phG=1+0.6*phW; var pL=(inPL*(1-phW)+yL*phW)*phG, pR=(inPR*(1-phW)+yR*phW)*phG;
        choEns.run(sC,0.9);
        var oL=(dryL+pL+mL+choEns.L)*master, oR=(dryR+pR+mR+choEns.R)*master;
        var hL=oL-dcxL+0.9995*dcL; dcxL=oL; dcL=hL; var hR=oR-dcxR+0.9995*dcR; dcxR=oR; dcR=hR;
        var spT=D.space<0.5?D.space*2:1+(D.space-0.5)*1.2, spU=D.space>0.5?(D.space-0.5)*0.9:0; spSd+=(spT-spSd)*0.002; spDc+=(spU-spDc)*0.002;
        var spM=(hL+hR)*0.5, spS=(hL-hR)*0.5, spA=spB1[(spW-spD1)&4095], spY=spA-0.6*spM; spB1[spW]=spM+0.6*spY; var spC=spB2[(spW-spD2)&4095], spZ=spC-0.6*spY; spB2[spW]=spY+0.6*spZ; spW=(spW+1)&4095;
        spS=spS*spSd+spZ*spDc; hL=spM+spS; hR=spM-spS;
        if(eqM1!==0){ var ev3=hL-eqIc[1], ev1=eqA1*eqIc[0]+eqA2*ev3, ev2=eqIc[1]+eqA2*eqIc[0]+eqA3*ev3; eqIc[0]=2*ev1-eqIc[0]; eqIc[1]=2*ev2-eqIc[1]; hL+=eqM1*ev1;
          ev3=hR-eqIc[3]; ev1=eqA1*eqIc[2]+eqA2*ev3; ev2=eqIc[3]+eqA2*eqIc[2]+eqA3*ev3; eqIc[2]=2*ev1-eqIc[2]; eqIc[3]=2*ev2-eqIc[3]; hR+=eqM1*ev1; }
        outL[io]=hL; outR[io]=hR;
      }
      i+=len; ctlCount+=len;
    }
    // ---- FX page, then the output safety knee + meters ----
    if(fx) fx.process(outL,outR,N);
    for(var io2=0;io2<N;io2++){
      var hL2=outL[io2], hR2=outR[io2];
      var aL=hL2<0?-hL2:hL2; if(aL>0.7){ var yl=0.7+0.3*Math.tanh((aL-0.7)/0.3); hL2=hL2<0?-yl:yl; }
      var aR=hR2<0?-hR2:hR2; if(aR>0.7){ var yr=0.7+0.3*Math.tanh((aR-0.7)/0.3); hR2=hR2<0?-yr:yr; }
      outL[io2]=hL2; outR[io2]=hR2;
      var ab=aL>aR?aL:aR; if(ab>peak)peak=ab; sqL+=hL2*hL2; sqR+=hR2*hR2; if(aL>pkL)pkL=aL; if(aR>pkR)pkR=aR; nMon++;
    }
    postCount+=N;
    if(S.post&&postCount>sr/30){ postCount=0; var nn=Math.max(1,nMon); S.post({t:'mon',pk:peak,na:nActive,rl:Math.sqrt(sqL/nn),rr:Math.sqrt(sqR/nn),pl:pkL,pr:pkR,ex:eqX,ey:eqY,eu:(eqMix>0.5&&eqTime<D.eqT*1.5)?1:0,lp:[lfoPh[0],lfoPh[1],lfoPh[2],lfoPh[3],lfoPh[4],lfoPh[5]]}); peak=0; sqL=sqR=pkL=pkR=0; nMon=0; }
  };
}
