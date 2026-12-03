"""Generates reference.json for @lever/stats from closed forms (spec 002, section 8).

Standard library only (no scipy). Usage: python3 generate.py > reference.json
Sufficient-statistics inputs are the same ones the gold stores (n, sum, sum of squares...).
"""
import math, json
from statistics import NormalDist
N=NormalDist()

# --- Student t, from the regularized incomplete beta function (continued fraction, Lentz) ---
# two-sided p-value: P(|T| > t) = I_x(df/2, 1/2), with x = df / (df + t^2)
def betacf(a,b,x):
    MAXIT,EPS,FPMIN=500,3e-16,1e-300
    qab,qap,qam=a+b,a+1,a-1; c=1; d=1-qab*x/qap
    d=1/(d if abs(d)>FPMIN else FPMIN); h=d
    for m in range(1,MAXIT):
        m2=2*m; aa=m*(b-m)*x/((qam+m2)*(a+m2))
        d=1+aa*d; d=FPMIN if abs(d)<FPMIN else d; c=1+aa/c; c=FPMIN if abs(c)<FPMIN else c; d=1/d; h*=d*c
        aa=-(a+m)*(qab+m)*x/((a+m2)*(qap+m2))
        d=1+aa*d; d=FPMIN if abs(d)<FPMIN else d; c=1+aa/c; c=FPMIN if abs(c)<FPMIN else c; d=1/d; de=d*c; h*=de
        if abs(de-1)<EPS: break
    return h
def ibeta(a,b,x):
    if x<=0: return 0.0
    if x>=1: return 1.0
    bt=math.exp(math.lgamma(a+b)-math.lgamma(a)-math.lgamma(b)+a*math.log(x)+b*math.log(1-x))
    return bt*betacf(a,b,x)/a if x<(a+1)/(a+b+2) else 1-bt*betacf(b,a,1-x)/b
def t_sf2(t,df): return ibeta(df/2,0.5,df/(df+t*t))  # two-sided p
def t_ppf(q,df):
    # bisection on the t CDF: F(t) = 1 - p2(t)/2 for t >= 0
    lo,hi=0.0,100.0
    for _ in range(200):
        mid=(lo+hi)/2
        if 1-t_sf2(mid,df)/2<q: lo=mid
        else: hi=mid
    return (lo+hi)/2
out={}
# sanity check of the t quantile against the published table value t(0.975; 10) = 2.228138852
assert abs(t_ppf(0.975,10)-2.2281388519649385)<1e-9, t_ppf(0.975,10)
z=N.inv_cdf(0.975)

# --- A. Conversion, two-proportion z-test ---
# p_hat = sumY/n; delta = p_t - p_c
# z = delta / sqrt(p_pool (1-p_pool) (1/n_c + 1/n_t)), p_pool = (sumY_c+sumY_t)/(n_c+n_t)  (pooled SE under H0)
# p two-sided = 2 (1 - Phi(|z|)); one-sided 'greater' = 1 - Phi(z)
# CI abs: delta +- z_{.975} sqrt(p_c(1-p_c)/n_c + p_t(1-p_t)/n_t)  (unpooled SE)
# delta rel = delta / p_c; delta-method SE: sqrt(v_t/p_c^2 + p_t^2 v_c/p_c^4), v = p(1-p)/n
nc,yc,nt,yt=10000,1000,10000,1100
pc,pt=yc/nc,yt/nt; d=pt-pc
pp=(yc+yt)/(nc+nt); se0=math.sqrt(pp*(1-pp)*(1/nc+1/nt)); zs=d/se0; p=2*(1-N.cdf(abs(zs)))
se=math.sqrt(pc*(1-pc)/nc+pt*(1-pt)/nt)
vc,vt=pc*(1-pc)/nc,pt*(1-pt)/nt
rel=d/pc; serel=math.sqrt(vt/pc**2+pt**2*vc/pc**4)
out['conversion']=dict(control=dict(n=nc,sumY=yc),treatment=dict(n=nt,sumY=yt),valueControl=pc,valueTreatment=pt,deltaAbs=d,ciLow=d-z*se,ciHigh=d+z*se,z=zs,pValue=p,pValueGreater=1-N.cdf(zs),deltaRel=rel,ciRelLow=rel-z*serel,ciRelHigh=rel+z*serel)

# --- B. Welch t-test from sufficient statistics ---
# mean = sumY/n; s^2 = (sumY2 - n mean^2)/(n-1)
# a = s_c^2/n_c, b = s_t^2/n_t; SE = sqrt(a+b); t = (m_t - m_c)/SE
# Welch-Satterthwaite: df = (a+b)^2 / (a^2/(n_c-1) + b^2/(n_t-1))
# p two-sided = P(|T_df| > |t|); CI abs: delta +- t_{.975,df} SE
# delta rel = delta / m_c; CI rel by the delta method (normal quantile, as in A):
#   SE_rel = sqrt(b/m_c^2 + m_t^2 a/m_c^4); CI rel = delta_rel +- z_{.975} SE_rel
def mom(n,s,s2):
    m=s/n; v=(s2-n*m*m)/(n-1); return m,v
c=dict(n=50,sumY=500,sumY2=5441); t=dict(n=40,sumY=460,sumY2=5914)
mc,vc=mom(**{'n':c['n'],'s':c['sumY'],'s2':c['sumY2']}); mt,vt=mom(t['n'],t['sumY'],t['sumY2'])
a,b=vc/c['n'],vt/t['n']; se=math.sqrt(a+b); df=(a+b)**2/(a*a/(c['n']-1)+b*b/(t['n']-1))
ts=(mt-mc)/se; p=t_sf2(abs(ts),df); q=t_ppf(0.975,df)
relw=(mt-mc)/mc; serelw=math.sqrt(b/mc**2+mt**2*a/mc**4)
out['welch']=dict(control=c,treatment=t,meanControl=mc,varControl=vc,meanTreatment=mt,varTreatment=vt,deltaAbs=mt-mc,df=df,t=ts,pValue=p,tCrit=q,ciLow=mt-mc-q*se,ciHigh=mt-mc+q*se,deltaRel=relw,ciRelLow=relw-z*serelw,ciRelHigh=relw+z*serelw)

# --- C. Ratio metric, delta method ---
# means mn = sumNum/n, md = sumDen/n; sample variances vn, vd and covariance cov (n-1 denominators)
# R = mn/md; Var(R) = (vn/md^2 - 2 mn cov/md^3 + mn^2 vd/md^4) / n
# delta = R_t - R_c; z = delta / sqrt(Var_c + Var_t); p = 2 (1 - Phi(|z|)); CI: delta +- z_{.975} SE
def rstat(n,sumNum,sumNum2,sumDen,sumDen2,sumNumDen):
    mn,md=sumNum/n,sumDen/n
    vn=(sumNum2-n*mn*mn)/(n-1); vd=(sumDen2-n*md*md)/(n-1); cov=(sumNumDen-n*mn*md)/(n-1)
    r=mn/md; var=(vn/md**2-2*mn*cov/md**3+mn**2*vd/md**4)/n
    return r,var,(vn,vd,cov)
rc=dict(n=1000,sumNum=2000,sumNum2=6000,sumDen=10000,sumDen2=120000,sumNumDen=24000)
rt=dict(n=1000,sumNum=2300,sumNum2=7000,sumDen=10200,sumDen2=125000,sumNumDen=27000)
R1,V1,m1=rstat(**rc); R2,V2,m2=rstat(**rt)
# sanity: the moments must be a valid covariance matrix (|corr| <= 1)
assert abs(m1[2])<=math.sqrt(m1[0]*m1[1]) and abs(m2[2])<=math.sqrt(m2[0]*m2[1])
d=R2-R1; se=math.sqrt(V1+V2); zs=d/se
out['ratio']=dict(control=rc,treatment=rt,ratioControl=R1,varRatioControl=V1,ratioTreatment=R2,varRatioTreatment=V2,deltaAbs=d,z=zs,pValue=2*(1-N.cdf(abs(zs))),ciLow=d-z*se,ciHigh=d+z*se)

# --- E. CUPED on a mean metric ---
# pooled over both arms: theta = cov(X,Y)/var(X) (n-1 denominators), mean X pooled
# adjusted mean_k = mean Y_k - theta (mean X_k - mean X pooled)
# adjusted variance_k = var Y_k - 2 theta cov_k + theta^2 var X_k
# then Welch on the adjusted moments (A_k = adjVar_k/n_k; df Welch-Satterthwaite; t CI)
def cuped_case(cc,ct,metric='mean'):
    def cm(s):
        n=s['n'];my=s['sumY']/n;mx=s['sumX']/n
        return n,my,mx,(s['sumY2']-n*my*my)/(n-1),(s['sumX2']-n*mx*mx)/(n-1),(s['sumXY']-n*mx*my)/(n-1)
    N_=cc['n']+ct['n']
    ty={k:cc[k]+ct[k] for k in cc if k!='n'}
    myp=ty['sumY']/N_; mxp=ty['sumX']/N_
    covp=(ty['sumXY']-N_*mxp*myp)/(N_-1); varxp=(ty['sumX2']-N_*mxp*mxp)/(N_-1)
    theta=covp/varxp
    res={}
    for name,s in (('control',cc),('treatment',ct)):
        n,my,mx,vy,vx,cxy=cm(s)
        assert 0.5<cxy/math.sqrt(vx*vy)<0.95 if metric=='mean' else 0.3<cxy/math.sqrt(vx*vy)<0.95  # strong correlation in both arms
        res[name]=(n,my-theta*(mx-mxp),vy-2*theta*cxy+theta**2*vx,vy)
    (n1,a1,va1,vy1),(n2,a2,va2,vy2)=res['control'],res['treatment']
    A,B=va1/n1,va2/n2; se=math.sqrt(A+B)
    seu=math.sqrt(vy1/n1+vy2/n2)  # unadjusted SE, for the variance-reduction comparison
    base=dict(control=cc,treatment=ct,theta=theta,meanXPooled=mxp,adjMeanControl=a1,adjMeanTreatment=a2,adjVarControl=va1,adjVarTreatment=va2,deltaAbs=a2-a1,seAdjusted=se,seUnadjusted=seu)
    if metric=='conversion':
        # Wald z on the adjusted, unpooled variance (interpretation D6.5, to confirm): p = 2 (1 - Phi(|z|))
        zs=(a2-a1)/se
        return dict(base,z=zs,pValue=2*(1-N.cdf(abs(zs))),ciLow=a2-a1-z*se,ciHigh=a2-a1+z*se)
    df=(A+B)**2/(A*A/(n1-1)+B*B/(n2-1)); ts=(a2-a1)/se; q=t_ppf(0.975,df)
    return dict(base,df=df,t=ts,pValue=t_sf2(abs(ts),df),ciLow=a2-a1-q*se,ciHigh=a2-a1+q*se)
cc=dict(n=1000,sumY=10000,sumY2=125000,sumX=9000,sumX2=100000,sumXY=105000)
ct=dict(n=1000,sumY=10500,sumY2=135000,sumX=9100,sumX2=102000,sumXY=110000)
out['cuped']=cuped_case(cc,ct)

# --- E2. CUPED when some users have no history (002/AC-8.4): x = 0 for them, and they stay in n ---
# deterministic integer data, no RNG: x_i = i % 7 (0 when i % 5 == 0), y_i = 2 x_i + (37 i % 11) (+1 in treatment)
def arm(offset):
    n=500; sx=sx2=sy=sy2=sxy=0
    for i in range(n):
        x=0 if i%5==0 else i%7
        y=2*x+(37*i%11)+offset
        sx+=x; sx2+=x*x; sy+=y; sy2+=y*y; sxy+=x*y
    return dict(n=n,sumY=sy,sumY2=sy2,sumX=sx,sumX2=sx2,sumXY=sxy)
out['cupedNoHistory']=cuped_case(arm(0),arm(1))

# --- E3. CUPED on a conversion metric (002/AC-8.1, interpretation D6.5 to confirm) ---
# y and x are 0/1 (x = converted in the pre-period), so sumY2 = sumY and sumX2 = sumX.
# theta and adjusted moments as in E; the test is a Wald z on the adjusted, unpooled variance:
#   z = (a_t - a_c) / sqrt(adjVar_c/n_c + adjVar_t/n_t); p = 2 (1 - Phi(|z|)); CI = delta +- z_{.975} SE
# deterministic integer data, no RNG: x_i = 1 when i % 5 < 2; y_i depends on x_i and i
def conv_arm(treated):
    n=1000; sx=sy=sxy=0
    for i in range(n):
        x=1 if i%5<2 else 0
        y=1 if ((x and (7*i)%10<6) or (not x and (7*i)%10<2)) else 0
        if treated and i%13==0: y=1
        sx+=x; sy+=y; sxy+=x*y
    return dict(n=n,sumY=sy,sumY2=sy,sumX=sx,sumX2=sx,sumXY=sxy)
out['cupedConversion']=cuped_case(conv_arm(False),conv_arm(True),'conversion')

# --- F. SRM, chi-square goodness of fit ---
# expected_i = total * w_i / sum(w); chi2 = sum (obs - exp)^2 / exp; df = k - 1
# df 1: p = 2 (1 - Phi(sqrt(chi2))); df 2: p = exp(-chi2/2); alert when p < 0.001
def srm(users,w):
    T=sum(users); e=[T*x/sum(w) for x in w]; chi=sum((o-x)**2/x for o,x in zip(users,e)); k=len(users)-1
    if k>2: raise ValueError('srm: df=%d > 2 needs the chi-square survival function, which is not implemented here' % k)
    p=2*(1-N.cdf(math.sqrt(chi))) if k==1 else math.exp(-chi/2)
    return dict(users=users,weightsBps=w,expected=e,chi2=chi,df=k,pValue=p,alert=p<0.001)
out['srm']=[srm([10000,10400],[5000,5000]),srm([10000,10600],[5000,5000]),srm([5000,5100,9800],[2500,2500,5000]),srm([10000,10000],[5000,5000])]

# --- G. Holm step-down ---
# sort ascending; adjusted_(r) = max over previous of min(1, (m - r) p_(r)), r = 0..m-1; monotone running max
def holm(ps):
    m=len(ps); o=sorted(range(m),key=lambda i:ps[i]); adj=[0]*m; run=0
    for r,i in enumerate(o): run=max(run,min(1,(m-r)*ps[i])); adj[i]=run
    return adj
out['holm']=[dict(p=[0.01,0.04,0.03],adjusted=holm([0.01,0.04,0.03])),dict(p=[0.02],adjusted=holm([0.02])),dict(p=[0.3,0.6],adjusted=holm([0.3,0.6]))]

# --- H. Sample size per variant ---
# k = variants - 1 comparisons against control (Bonferroni); alpha' = alpha / k; z_a = z_{1 - alpha'/2}, z_b = z_power
# conversion: n = (z_a + z_b)^2 (p1(1-p1) + p2(1-p2)) / mde^2, p2 = p1 + mde (absolute); relative mde = value * p1
# mean:       n = 2 (z_a + z_b)^2 sd^2 / mde^2
# perVariant = ceil(raw)
def ssc(p,mde,alpha=0.05,power=0.8,k=1):
    za=N.inv_cdf(1-alpha/(2*k)); zb=N.inv_cdf(power); p2=p+mde
    raw=(za+zb)**2*(p*(1-p)+p2*(1-p2))/mde**2; return raw,math.ceil(raw)
def ssm(sd,mde,alpha=0.05,power=0.8,k=1):
    za=N.inv_cdf(1-alpha/(2*k)); zb=N.inv_cdf(power); raw=2*(za+zb)**2*sd**2/mde**2; return raw,math.ceil(raw)
out['sampleSize']=[
 dict(case='AC-5.1 abs',metricType='conversion',baseRate=0.10,mde=dict(kind='absolute',value=0.01),alpha=0.05,power=0.8,variants=2,alphaPerComparison=0.05,raw=ssc(0.10,0.01)[0],perVariant=ssc(0.10,0.01)[1]),
 dict(case='relative 10%',metricType='conversion',baseRate=0.10,mde=dict(kind='relative',value=0.10),alpha=0.05,power=0.8,variants=2,alphaPerComparison=0.05,raw=ssc(0.10,0.01)[0],perVariant=ssc(0.10,0.01)[1]),
 dict(case='AC-5.2 mean',metricType='mean',baseMean=100,baseSd=50,mde=dict(kind='absolute',value=5),alpha=0.05,power=0.8,variants=2,alphaPerComparison=0.05,raw=ssm(50,5)[0],perVariant=ssm(50,5)[1]),
 dict(case='AC-5.3 3 variants',metricType='conversion',baseRate=0.10,mde=dict(kind='absolute',value=0.01),alpha=0.05,power=0.8,variants=3,alphaPerComparison=0.025,raw=ssc(0.10,0.01,k=2)[0],perVariant=ssc(0.10,0.01,k=2)[1]),
 dict(case='alpha .01 power .9',metricType='conversion',baseRate=0.05,mde=dict(kind='relative',value=0.20),alpha=0.01,power=0.9,variants=2,alphaPerComparison=0.01,raw=ssc(0.05,0.01,0.01,0.9)[0],perVariant=ssc(0.05,0.01,0.01,0.9)[1]),
]
print(json.dumps(out,indent=1))
