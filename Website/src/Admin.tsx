import { useState, useEffect, useRef } from 'react'
import './admin.css'

type Day = {date:string; created:number; players:number; starts:number}
type Report = {
  accounts:number; played:number; repeat:number; starts:number; finished:number; end:number; now:number
  days:Day[]
  retention:{day:number; eligible:number; returned:number}[]
  periods:{length:number; players:number; previous:number; seconds:number; finished:number
    modes:{mode:string; starts:number; players:number}[]}[]
}
const num=(n:number)=>n.toLocaleString('fr-FR',{maximumFractionDigits:1})
const pct=(n:number,d:number)=>d ? num(100*n/d)+' %':'—'
const names:Record<string,string>={solo:'Solo',duo:'Duo',lategame_solo:'LateGame Solo',lategame_duo:'LateGame Duo'}
const series={players:'Joueurs uniques',created:'Comptes créés',starts:'Participations'}
function Tile({label,value,note}:{label:string;value:string;note:string}) {
  return <article><small>{label}</small><strong>{value}</strong><span>{note}</span></article>
}
function Panel({data:d}:{data:Report}) {
  const [range,setRange]=useState(30)
  const [metric,setMetric]=useState<keyof typeof series>('players')
  const [index,setIndex]=useState(-1)
  const p=d.periods.find(x=>x.length===range)!
  const days=d.days.slice(-range), day=days[index]??days[range-1]
  const max=Math.max(1,...days.map(x=>x[metric]))
  const total=days.reduce((sum,x)=>sum+x.starts,0)
  const csv='date_utc,comptes,joueurs,participations\n'+days.map(x=>[x.date,x.created,x.players,x.starts].join(',')).join('\n')
  const delta=p.players-p.previous
  return <>
    <div className="ad-title"><div><small>Depuis le lancement</small><h1>Vue d’ensemble</h1></div>
      <span>Actualisé à {new Date(d.now).toLocaleTimeString('fr-CH')} · Heure locale</span></div>
    <div className="ad-grid">
      <Tile label="Comptes créés" value={num(d.accounts)} note={num(d.accounts-d.played)+' sans partie enregistrée'}/>
      <Tile label="Ont joué" value={num(d.played)} note={pct(d.played,d.accounts)+' des comptes'}/>
      <Tile label="Revenus un autre jour" value={num(d.repeat)} note={pct(d.repeat,d.played)+' des joueurs'}/>
      <Tile label="Participations" value={num(d.starts)} note={num(d.finished)+' avec une fin enregistrée'}/>
    </div>
    <div className="ad-title"><h2>Activité</h2><div>{d.periods.map(x=><button key={x.length} aria-pressed={range===x.length} onClick={()=>{setRange(x.length);setIndex(-1)}}>{x.length} j</button>)}</div></div>
    <div className="ad-grid">
      <Tile label="Joueurs actifs" value={num(p.players)} note={(delta>0?'+':'')+num(delta)+' vs période précédente'}/>
      <Tile label="Nouveaux comptes" value={num(days.reduce((s,x)=>s+x.created,0))} note={num(days.at(-1)!.created)+' aujourd’hui'}/>
      <Tile label="Participations" value={num(total)} note={p.players?num(total/p.players)+' par joueur':'Aucun joueur'}/>
      <Tile label="Temps cumulé" value={num(p.seconds/3600)+' h'} note={p.finished?num(p.seconds/p.finished/60)+' min en moyenne':'Aucune durée disponible'}/>
    </div>
    <section>
      <div className="ad-row"><select aria-label="Indicateur" value={metric} onChange={e=>setMetric(e.target.value as keyof typeof series)}>
        {Object.entries(series).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>
        <a download={'saturn-'+range+'j.csv'} href={'data:text/csv;charset=utf-8,'+encodeURIComponent(csv)}>Exporter CSV ↓</a></div>
      <div className="ad-read">{day.date} <b>{num(day[metric])}</b></div>
      <div className="ad-bars">{days.map((x,i)=><button key={x.date} aria-label={x.date+' · '+x[metric]} aria-pressed={day===x}
        onFocus={()=>setIndex(i)} onMouseEnter={()=>setIndex(i)} onClick={()=>setIndex(i)}>
        <i style={{height:100*x[metric]/max+'%'}}/></button>)}</div>
      <div className="ad-row"><span>{days[0].date}</span><span>UTC · dernier jour en cours</span><span>{days.at(-1)!.date}</span></div>
    </section>
    <div className="ad-split">
      <section><h2>Modes de jeu</h2><p>Participations sur {range} jours · joueurs distincts par mode</p>
        {!total && <p>Aucune partie sur cette période.</p>}
        {p.modes.map(m=><div key={m.mode} className="ad-line"><div className="ad-row"><b>{names[m.mode]??m.mode}</b><span>{num(m.players)} joueurs</span><b>{num(m.starts)}</b></div>
          <progress value={m.starts} max={total}/></div>)}</section>
      <section><h2>Rétention</h2><p>Retour le jour exact après la première partie observée · tout l’historique</p>
        {d.retention.map(r=><div key={r.day} className="ad-line"><div className="ad-row"><b>J+{r.day}</b><span>{num(r.returned)} sur {num(r.eligible)} éligibles</span><b>{pct(r.returned,r.eligible)}</b></div>
          <progress value={r.returned} max={r.eligible||1}/></div>)}</section>
    </div>
    <footer>Une participation correspond à un compte entré en partie, même sans fin enregistrée. Le temps de jeu couvre les participations terminées. Les 200 dernières participations par compte sont conservées. Les totaux historiques peuvent donc être sous-estimés et la première date décalée. La rétention exclut les jours incomplets. Les périodes incluent aujourd’hui.</footer>
  </>
}

export default function Admin(){
  const [data,setData]=useState<Report|null>(null)
  const [busy,setBusy]=useState(true)
  const [error,setError]=useState('')
  const seq=useRef(0)
  async function request(action:string,body?:FormData){
    const id=++seq.current
    setBusy(true);setError('')
    try{
      const call=(route:string)=>fetch('/api/admin/'+route,{method:route==='overview'?'GET':'POST',cache:'no-store',
        headers:{'X-Saturn-Admin':'1','Content-Type':'application/json'},
        body:route==='login'&&body?JSON.stringify(Object.fromEntries(body)):undefined})
      let res=await call(action)
      if(action==='login' && res.ok) res=await call('overview')
      if(id!==seq.current)return
      if(res.status===401 && action==='overview'){setData(null);return}
      if(!res.ok)throw Error(res.status===429?'Trop de tentatives. Réessaie dans 15 minutes.':res.status===401?'Identifiants incorrects.':'Service indisponible.')
      const report=action==='logout'?null:await res.json()
      if(id===seq.current)setData(report)
    }catch(e){if(id===seq.current)setError(e instanceof Error?e.message:'Connexion impossible.')}
    finally{if(id===seq.current)setBusy(false)}
  }
  useEffect(()=>{document.title='Administration · SaturnFN';void request('overview');return ()=>{seq.current++}},[])
  useEffect(()=>{
    if(!data)return
    const timer=setTimeout(()=>{seq.current++;setData(null);setBusy(false);setError('Session expirée.')},Math.max(0,data.end-Date.now()))
    return ()=>clearTimeout(timer)
  },[data])
  return <main className="sfn-admin"><div className="shell">
    <header><a className="brand" href="/"><img src="/assets/saturn-logo.png" alt=""/>SATURNFN</a>
      {data?<div><button disabled={busy} onClick={()=>request('overview')}>Actualiser</button><button disabled={busy} onClick={()=>request('logout')}>Déconnexion</button></div>:<small>Accès privé</small>}</header>
    {data?<>{error&&<p role="alert">{error}</p>}<Panel data={data}/></>:
      <form onSubmit={e=>{e.preventDefault();void request('login',new FormData(e.currentTarget));e.currentTarget.reset()}}>
        <small>SaturnFN · Administration</small><h1>Connexion</h1>
        <label>Identifiant<input name="username" required autoComplete="username" /></label>
        <label>Mot de passe<input name="password" required type="password" autoComplete="current-password"/></label>
        {error&&<p role="alert">{error}</p>}
        <button className="download-button" disabled={busy}>{busy?'Vérification…':'Se connecter →'}</button>
      </form>}
  </div></main>
}
