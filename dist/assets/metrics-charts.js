import {element as el} from "./hub-common.js";
import {daily} from "./metrics-model.js";

export const fmt=value=>value.toLocaleString("pt-BR",{maximumFractionDigits:1});
export const dayLabel=day=>day.slice(5).split("-").reverse().join("/");
export function button(text,action,className="secondary") {
  const b=el("button",className,text);
  b.type="button"; b.onclick=action;
  return b;
}
const paths={
  systems:"M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  reload:"M3 11a9 9 0 0 1 15-6l3 3m0-6v6h-6M21 13a9 9 0 0 1-15 6l-3-3m0 6v-6h6",
  activity:"M2 12h5l3-9 4 18 3-9h5",
  people:"M15 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M12 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0M16 4a3.5 3.5 0 0 1 0 6.5M22 21v-2a4 4 0 0 0-4-4",
  calendar:"M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2M3 10h18M8 3v4M16 3v4M9 15l2 2 4-4",
  chart:"M4 20v-6M10 20V5M16 20V9M22 20V3",
  filters:"M3 7h4m4 0h10M3 17h10m4 0h4M7 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0M13 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0"
};
function svg(tag,attrs) {
  const node=document.createElementNS("http://www.w3.org/2000/svg",tag);
  for (const [k,v] of Object.entries(attrs)) node.setAttribute(k,String(v));
  return node;
}
export function icon(name) {
  const mark=svg("svg",{viewBox:"0 0 24 24",fill:"none",stroke:"currentColor","stroke-width":1.8,
    "stroke-linecap":"round","stroke-linejoin":"round",width:18,height:18,"aria-hidden":true});
  mark.append(svg("path",{d:paths[name]}));
  return mark;
}

export function bars(headline,groups,select,hint) {
  const chart=el("section","mt-distribution");
  const top=el("div","mt-chart-title");
  top.append(el("h3","",headline));
  if (hint) top.append(el("span","",hint));
  chart.append(top);
  const list=el("div","mt-bars");
  const max=Math.max(1,...groups.map(item=>item.count||0));
  for (const item of groups) {
    const row=button("",()=>select(item.id),"mt-bar");
    const track=el("span","mt-track");
    const bar=el("span");
    bar.style.width=(100*(item.count||0)/max)+"%";
    track.append(bar);
    const value=item.count===null?"Indisponível":fmt(item.count)+(item.partial?" (parcial)":"");
    row.append(el("span","",item.label),el("strong","",value),track);
    list.append(row);
  }
  chart.append(list);
  return chart;
}

export function timeline(rows,range,select) {
  const series=daily(rows,range);
  const peak=series.reduce((a,b)=>b.count>a.count?b:a);
  const card=el("section","mt-timeline");
  const head=el("div","mt-chart-title");
  const note=el("span");
  const caption="Pico em "+dayLabel(peak.day)+" · "+fmt(peak.count);
  head.append(el("h3","","Ações por dia"),note);
  const graph=el("div","mt-plot");
  const max=Math.max(1,peak.count);
  const step=Math.ceil(max/4);
  const ticks=Math.min(4,max);
  const ceiling=ticks*step;
  const x=i=>series.length===1?50:100*i/(series.length-1);
  const y=v=>100-(v*100/ceiling);
  const art=svg("svg",{viewBox:"0 0 1000 200",preserveAspectRatio:"none","aria-hidden":true});
  const gradient=svg("linearGradient",{id:"mt-fade",x1:0,x2:0,y1:0,y2:1});
  for (const [offset,alpha] of [[0,.28],[1,.01]]) gradient.append(svg("stop",{offset,"stop-color":"#129887","stop-opacity":alpha}));
  art.append(gradient);
  for (let i=0;i<=ticks;i++) {
    const line=el("div","mt-gridline");
    line.style.top=y(i*step)+"%";
    line.append(el("span","",fmt(i*step)));
    graph.append(line);
  }
  const points=series.map(({count},i)=>[10*x(i),2*y(count)]);
  const line=points.map(([u,v],i)=>(i?"L":"M")+u+" "+v).join(" ");
  art.append(svg("path",{d:line+" L1000 200H0Z",fill:series.length>1?"url(#mt-fade)":"none"}),
    svg("path",{d:line,fill:"none",stroke:"#0c857a","stroke-width":2.6,"stroke-linejoin":"round","vector-effect":"non-scaling-stroke"}));
  graph.append(art);
  const marker=el("span","mt-marker");
  const dot=el("span","mt-dot");
  graph.append(marker,dot);
  const dates=el("div","mt-dates");
  const intervals=Math.min(series.length-1,5);
  for(let i=0;i<=intervals;i++){
    const idx=intervals?Math.round(i*(series.length-1)/intervals):0;
    const label=el("span","",dayLabel(series[idx].day));
    label.style.left=x(idx)+"%";
    dates.append(label);
  }
  graph.append(dates);
  let current;
  function highlight(i,rest=false) {
    current=i;
    const {count,day}=series[i];
    note.textContent=rest?caption:dayLabel(day)+" · "+fmt(count)+(count===1?" ação":" ações");
    marker.style.left=dot.style.left=x(i)+"%";
    dot.style.top=y(count)+"%";
    graph.setAttribute("aria-valuenow",String(i+1));
    graph.setAttribute("aria-valuetext",note.textContent);
  }
  function reset(){highlight(series.indexOf(peak),true);}
  reset();
  graph.tabIndex=0;
  graph.setAttribute("role","slider");
  graph.setAttribute("aria-label","Ações por dia. Use as setas para navegar e Enter para ver o dia.");
  graph.setAttribute("aria-valuemin","1");
  graph.setAttribute("aria-valuemax",String(series.length));
  function point(event) {
    const box=graph.getBoundingClientRect();
    const f=Math.min(1,Math.max(0,(event.clientX-box.left)/box.width));
    highlight(Math.round(f*(series.length-1)));
  }
  graph.onpointermove=point;
  graph.onpointerdown=point;
  graph.onpointerleave=()=>{if (document.activeElement!==graph) reset();};
  graph.onblur=reset;
  graph.onclick=event=>{point(event);select(series[current].day);};
  graph.onkeydown=event=>{
    const next={ArrowRight:current+1,ArrowUp:current+1,ArrowLeft:current-1,ArrowDown:current-1,Home:0,End:series.length-1};
    if (Object.hasOwn(next,event.key)) {
      event.preventDefault();highlight(Math.max(0,Math.min(series.length-1,next[event.key])));
    }
    if(event.key==="Enter") select(series[current].day);
  };
  const detail=el("details","mt-days");
  detail.append(el("summary","","Ver valores por dia"));
  const grid=el("div");
  for (const {day,count} of series) {
    const b=button(dayLabel(day),()=>select(day),"mt-day");
    b.title=day.split("-").reverse().join("/");
    b.append(el("strong","",fmt(count)));grid.append(b);
  }
  detail.append(grid);
  card.append(head,graph,detail);
  return card;
}
