const {app,BrowserWindow}=require("electron");
const fs=require("fs");
app.whenReady().then(async()=>{
 const w=new BrowserWindow({show:false,width:1100});
 const css=fs.readFileSync('src/styles.css','utf8');
 const src=fs.readFileSync('src/App.tsx','utf8');
 const row=src.slice(src.indexOf('className={`utterance-line-row'),src.indexOf('onClick={() => void learnVoice(clip)}'));
 if(!row.includes('has-playback') || row.indexOf('learn-voice')<row.indexOf('transcript-edit-button'))throw Error('order');
 await w.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent('<style>'+css+'</style><div id="test"></div>'));
 console.log(await w.webContents.executeJavaScript(`(()=>{
 let n=0; const widths=new Map();
 for(const width of [260,400,690,900])for(const mode of ['learn','plain','edit','silent'])for(const text of ['你好','这是会议中的一段较长发言。'.repeat(12)]){
 const el=document.querySelector('#test');el.style.width=width+'px';
 el.className='utterance-line-row '+(mode==='silent'?'no-playback':'has-playback');
 el.innerHTML=(mode==='silent'?'':'<button class="playback-jump-button"></button>')+(mode==='edit'?'<form class="transcript-correction-form"></form>':'<p class="utterance-text actionable-line">'+text+'</p><button class="locate-suggestion-line-button"></button><button class="transcript-edit-button"></button>')+(mode==='learn'?'<button class="learn-voice">这是我</button>':'');
 const body=el.querySelector('p,form');
 if(mode==='learn'){
   const btn=el.querySelector('.learn-voice');
   if(getComputedStyle(btn).opacity!=='0')throw Error('button visible at rest');
   widths.set(width,body.offsetWidth);
   btn.focus();
   if(getComputedStyle(btn).opacity!=='1'||body.offsetWidth!==widths.get(width))throw Error('focus layout');
   btn.blur();
 }
 if(mode==='plain'&&body.offsetWidth!==widths.get(width))throw Error('unequal bubble widths');
 if(body.offsetWidth<width-150||el.scrollWidth>width+1||Array.from(el.children).some(x=>Math.abs(x.offsetTop-body.offsetTop)>2))throw Error([width,mode,body.offsetWidth,el.scrollWidth]);
 n++;
 }return n+' layout checks passed'
 })()`)); app.quit()
}).catch(e=>{console.error(e);app.exit(1)})
