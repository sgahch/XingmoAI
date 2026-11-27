const state = { route: location.pathname === '/' ? '/chat' : location.pathname, conversations: [], conversationId: null, dashboard: null, keys: [], user: null, guestRemaining: 100, guestLimit: 100, pendingAttachment: null, chatMode: 'smart' };
const app = document.querySelector('#app');
const api = async (url, options) => { const response = await fetch(url, {...(options||{}), credentials: 'same-origin'}); let data = null; try { data = await response.json(); } catch(e) { data = null; } if (!response.ok) { const detail = data && (typeof data.message === 'string' ? data.message : (typeof data.error === 'string' ? data.error : data.error && data.error.message)); throw new Error(detail || ('请求未完成（HTTP ' + response.status + '）')); } return data; };
const escapeHtml = (text) => String(text).replace(/[&<>'"]/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[char]));
const passwordValidationError = password => {
  if (password.length < 8) return '密码至少 8 位，且需包含大写字母、小写字母、数字和特殊字符';
  if (!/[A-Z]/.test(password)) return '密码需包含至少 1 个大写字母';
  if (!/[a-z]/.test(password)) return '密码需包含至少 1 个小写字母';
  if (!/\d/.test(password)) return '密码需包含至少 1 个数字';
  if (!/[^A-Za-z0-9]/.test(password)) return '密码需包含至少 1 个特殊字符';
  return '';
};

// AI responses are Markdown. Render it in the browser instead of exposing the
// model's source syntax, while escaping all user/model content first.
function inlineMarkdown(value) {
  const tokens = [];
  const token = html => { const key = `\u0000${tokens.length}\u0000`; tokens.push(html); return key; };
  let text = escapeHtml(value);
  text = text.replace(/`([^`\n]+)`/g, (_, code) => token(`<code>${code}</code>`));
  text = text.replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+)(?:\s+\"([^\"]*)\")?\)/g, (_, alt, url, title) => token(`<img src="${url}" alt="${alt}"${title ? ` title="${title}"` : ''}>`));
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => token(`<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`));
  text = text.replace(/\*\*(.+?)\*\*|__(.+?)__/g, (_, strong, underscored) => `<strong>${strong || underscored}</strong>`);
  text = text.replace(/~~(.+?)~~/g, '<del>$1</del>');
  text = text.replace(/(?<![\w*])\*([^*\n]+)\*(?![\w*])|(?<![\w_])_([^_\n]+)_(?![\w_])/g, (_, italic, underscored) => `<em>${italic || underscored}</em>`);
  return text.replace(/\u0000(\d+)\u0000/g, (_, index) => tokens[Number(index)]);
}

function splitMarkdownTableRow(line) {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map(cell => cell.trim());
}

function isMarkdownTableSeparator(line) {
  return /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
}

function markdownToHtml(value) {
  const lines = String(value ?? '').replace(/\r\n?/g, '\n').split('\n');
  const html = [];
  let index = 0;
  const isBlank = line => !line.trim();
  const isBlockStart = line => /^\s*```/.test(line) || /^\s*#{1,6}\s+/.test(line) || /^\s*>/.test(line) || /^\s*(?:[-*+]\s+|\d+[.)]\s+)/.test(line) || /^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line);

  while (index < lines.length) {
    const line = lines[index];
    if (isBlank(line)) { index += 1; continue; }

    const fence = line.match(/^\s*```\s*([\w+-]*)\s*$/);
    if (fence) {
      const language = fence[1]; const code = []; index += 1;
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index])) { code.push(lines[index]); index += 1; }
      if (index < lines.length) index += 1;
      html.push(`<pre><code${language ? ` class="language-${escapeHtml(language)}"` : ''}>${escapeHtml(code.join('\n'))}</code></pre>`);
      continue;
    }

    const heading = line.match(/^\s*(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) { const level = heading[1].length; html.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`); index += 1; continue; }
    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) { html.push('<hr>'); index += 1; continue; }

    if (index + 1 < lines.length && line.includes('|') && isMarkdownTableSeparator(lines[index + 1])) {
      const headers = splitMarkdownTableRow(line); index += 2; const rows = [];
      while (index < lines.length && lines[index].includes('|') && !isBlank(lines[index])) { rows.push(splitMarkdownTableRow(lines[index])); index += 1; }
      html.push(`<div class="table-scroll"><table><thead><tr>${headers.map(cell => `<th>${inlineMarkdown(cell)}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${headers.map((_, cellIndex) => `<td>${inlineMarkdown(row[cellIndex] || '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }

    if (/^\s*>/.test(line)) {
      const quote = [];
      while (index < lines.length && /^\s*>/.test(lines[index])) { quote.push(lines[index].replace(/^\s*>\s?/, '')); index += 1; }
      html.push(`<blockquote>${quote.map(inlineMarkdown).join('<br>')}</blockquote>`); continue;
    }

    const unordered = line.match(/^\s*[-*+]\s+(.+)/); const ordered = line.match(/^\s*\d+[.)]\s+(.+)/);
    if (unordered || ordered) {
      const orderedList = !!ordered; const items = [];
      while (index < lines.length) {
        const match = lines[index].match(ordered ? /^\s*\d+[.)]\s+(.+)/ : /^\s*[-*+]\s+(.+)/);
        if (!match) break;
        const item = match[1]; const task = item.match(/^\[([ xX])\]\s*(.*)$/); const taskPrefix = task ? `<span class="task-check${task[1].toLowerCase() === 'x' ? ' is-done' : ''}">${task[1].toLowerCase() === 'x' ? '✓' : ''}</span>` : '';
        items.push(`<li>${taskPrefix}${inlineMarkdown(task ? task[2] : item)}</li>`); index += 1;
      }
      html.push(`<${orderedList ? 'ol' : 'ul'}>${items.join('')}</${orderedList ? 'ol' : 'ul'}>`); continue;
    }

    const paragraph = [line]; index += 1;
    while (index < lines.length && !isBlank(lines[index]) && !isBlockStart(lines[index]) && !(lines[index].includes('|') && isMarkdownTableSeparator(lines[index + 1] || ''))) { paragraph.push(lines[index]); index += 1; }
    html.push(`<p>${paragraph.map(inlineMarkdown).join('<br>')}</p>`);
  }
  return html.join('');
}

const logo = '<img src="/assets/stardevil-mark.png" alt="星魔 Logo">';
const chatLogo = '<img src="/assets/stardevil-mark.png" alt="星魔 Logo">';
const menuIcon = '<svg class="menu-icon" viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" focusable="false"><rect x="2" y="4.4" width="16" height="1.7" rx="0.85" fill="currentColor"></rect><rect x="2" y="9.15" width="16" height="1.7" rx="0.85" fill="currentColor"></rect><rect x="2" y="13.9" width="16" height="1.7" rx="0.85" fill="currentColor"></rect></svg>';
const isMobile = () => window.matchMedia('(max-width:760px)').matches;
function setSidebar(open) { const shell = document.querySelector('.chat-shell'); if (shell) shell.classList.toggle('sidebar-open', !!open); }
function closeSidebar() { setSidebar(false); }

function nav() { return `<header class="topbar"><a class="brand" href="/chat" data-route>${logo}<span>星魔<small>STARDEVIL</small></span></a><nav class="nav"><button data-route="/chat" class="${state.route==='/chat'?'active':''}">智能对话</button><button data-route="/admin" class="${state.route==='/admin'?'active':''}">控制台</button><button data-route="/developer" class="${state.route==='/developer'?'active':''}">开发者</button></nav><div class="top-actions"><span class="status">服务正常</span><span class="user-name">${state.user?state.user.username:''}</span><button data-action="logout" class="top-logout">退出</button><span class="avatar">${state.user&&state.user.username?state.user.username[0].toUpperCase():'Y'}</span></div></header>`; }
function shell(body) { app.innerHTML = `<main class="shell">${nav()}${body}</main>`; bindRoutes(); }
function bindRoutes() { document.querySelectorAll('[data-route]').forEach(item => item.addEventListener('click', event => { event.preventDefault(); navigate(item.dataset.route || item.getAttribute('href')); })); }
function navigate(path) { history.pushState({}, '', path); state.route=path; render(); }
window.addEventListener('popstate', () => { state.route=location.pathname; render(); });

async function renderChat() {
  await loadConversations();
  app.innerHTML = `<main class="chat-shell">
    <aside class="doubao-sidebar">
      <a class="chat-brand" href="/chat" data-route>${chatLogo}<span><b>星魔</b></span></a>
      <button id="newChat" class="side-new"><b>+</b><span>新建对话</span></button>
      <nav class="side-actions">
        <button class="side-action active"><i>◌</i><span>智能对话</span></button>
        ${state.user ? '<button class="side-action" data-route="/admin"><i>□</i><span>控制台</span></button><button class="side-action" data-route="/developer"><i>⌘</i><span>API 服务</span></button>' : '<button class="side-action" data-route="/login"><i>↗</i><span>注册 / 登录</span></button>'}
      </nav>
      ${state.user ? `<div class="history-head"><span>最近对话</span><small>${state.conversations.length}</small></div><div id="conversationList" class="history-list">${conversationList()}</div>` : `<div class="guest-usage"><strong>访客体验</strong><span>还可发送 <b>${state.guestRemaining}</b> / ${state.guestLimit} 条消息</span><p>注册并登录后，聊天记录会保存，并可永久免费无限使用。</p><button class="button small" data-route="/login">注册 / 登录</button></div>`}
      <div class="sidebar-foot"><span class="foot-avatar">${state.user&&state.user.username?state.user.username[0].toUpperCase():'访'}</span><span><b>${state.user?state.user.username:'访客'}</b><small>${state.user?'星魔工作空间':'未保存对话'}</small></span>${state.user ? '<button title="控制台" data-route="/admin">...</button><button title="退出登录" data-action="logout">⎋</button>' : '<button title="注册或登录" data-route="/login">↗</button>'}</div>
    </aside>
    <div class="sidebar-scrim" data-action="close-sidebar" aria-hidden="true"></div>
    <section class="doubao-main">
      <header class="chat-topline"><button class="collapse-button" data-action="toggle-sidebar" aria-label="打开侧边栏" title="侧边栏">${menuIcon}</button><div class="chat-top-actions"><button title="模型状态">服务正常</button><button title="更多操作">...</button></div></header>
      <section class="doubao-stage">
        <div id="chatScroll" class="doubao-scroll"><div id="chatContent">${state.conversationId ? '<div class="message-list"></div>' : welcome()}</div></div>
        <div class="doubao-composer-wrap"><div class="doubao-composer">
          <input id="fileInput" type="file" hidden accept=".txt,.md,.markdown,.csv,.json,.log,.docx,.pdf,image/png,image/jpeg,image/gif,image/webp,text/plain,text/markdown,text/csv,application/json,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document">
          <div id="attachmentPreview" class="attachment-preview" aria-live="polite"></div>
          <textarea id="prompt" placeholder="${state.chatMode === 'knowledge' ? '请输入要查询的企业知识问题' : '发消息给星魔'}" aria-label="输入问题"></textarea>
          <div class="composer-tools"><div><button type="button" class="tool-plus" title="上传文件作为参考" aria-label="上传文件作为参考">+</button><button type="button" class="composer-tool ${state.chatMode === 'smart' ? 'active' : ''}" data-chat-mode="smart" aria-pressed="${state.chatMode === 'smart'}" title="普通对话、上下文记忆、时间和天气查询">智能对话</button><button type="button" class="composer-tool ${state.chatMode === 'knowledge' ? 'active' : ''}" data-chat-mode="knowledge" aria-pressed="${state.chatMode === 'knowledge'}" title="优先基于企业知识库回答，并显示资料来源">企业知识</button></div><button id="send" class="doubao-send" disabled title="发送消息">↑</button></div>
        </div><p class="composer-note">${state.user ? '星魔可能会生成不准确信息，请以实际业务资料为准' : `访客还可发送 ${state.guestRemaining} 条消息 · 注册登录后永久免费无限使用`}</p></div>
      </section>
    </section>
  </main>`;
  bindRoutes();
  document.querySelector('#newChat').addEventListener('click', newChat);
  document.querySelector('#send').addEventListener('click', sendMessage);
  const prompt = document.querySelector('#prompt');
  const fileInput = document.querySelector('#fileInput');
  const fileButton = document.querySelector('.tool-plus');
  fileButton.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => handleAttachmentSelection(fileInput.files?.[0]));
  renderAttachmentPreview();
  prompt.addEventListener('input', () => document.querySelector('#send').disabled = !prompt.value.trim());
  prompt.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); sendMessage(); } });
  document.querySelectorAll('[data-conversation]').forEach(button => button.addEventListener('click', () => openConversation(button.dataset.conversation)));
  if (state.conversationId) await openConversation(state.conversationId, false);
}
function welcome(){return `<div class="doubao-welcome"><div class="welcome-brand"><div class="welcome-mark">${chatLogo}</div><small>STARDEVIL</small></div><h1>有什么我能帮你的吗？</h1><p>星魔企业智能助手，为业务咨询、资料问答和智能服务提供支持。</p><div class="mode-switch"><button class="selected">对话</button><button>工作</button></div><div class="recommend-label">为你推荐</div><div class="recommend-list"><button data-prompt="介绍一下星魔可以为企业提供哪些能力">介绍一下星魔可以为企业提供哪些能力</button><button data-prompt="如何通过 API 接入星魔的智能对话能力">如何通过 API 接入星魔的智能对话能力</button><button data-prompt="帮我整理一个智能客服的落地方案">帮我整理一个智能客服的落地方案</button><button data-prompt="根据企业资料生成一份客户服务介绍">根据企业资料生成一份客户服务介绍</button></div></div>`;}
function conversationList(){return state.conversations.length?state.conversations.map(item=>`<button class="conversation ${item.id===state.conversationId?'active':''}" data-conversation="${item.id}" title="${escapeHtml(item.title)}"><i>◌</i><span>${escapeHtml(item.title)}</span></button>`).join(''):'<p class="empty-history">暂时没有对话</p>';}
async function loadConversations(){state.conversations=state.user?await api('/api/conversations'):[];}
async function newChat(){state.conversationId=null; await renderChat();}
async function openConversation(id, refresh=true){state.conversationId=id;if(refresh)return renderChat();closeSidebar();const messages=await api(`/api/conversations/${id}`);const list=document.querySelector('.message-list');if(!list)return;list.innerHTML=messages.map(message=>messageHtml(message.role,message.content,message.sources||[])).join('');document.querySelector('#chatScroll').scrollTop=999999;}
function messageAvatar(role){return role==='assistant'?'<img src="/assets/stardevil-mark.png" alt="星魔">':escapeHtml(state.user?.username?.trim()?.[0]?.toUpperCase()||'访');}
function sourceHtml(sources){return `<div class="source-list"><span>参考资料</span>${sources.map(source=>`<b title="相关度 ${Number(source.score||0).toFixed(2)}">${escapeHtml(source.name)}${source.chunk_index===undefined?'':` · 片段 ${Number(source.chunk_index)+1}`}</b>`).join('')}</div>`;}
// Prefer the server-generated neural MP3. Embedded apps need a slightly
// different path because a WebView may drop the original tap permission after
// an async fetch/blob step. Keep one real audio element in the DOM so both
// paths work in Android/iOS WebViews as well as normal browsers.
const speechState={button:null,runId:0,speaking:false,loading:false,audio:null,audioUrl:'',audioText:'',mode:null,request:null};
function speechIconHtml(icon){
  if(icon==='🔊')return '<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d="M3.5 8.25h3l4-3.25v10l-4-3.25h-3z"/><path d="M13.25 8a3 3 0 0 1 0 4"/><path d="M15.75 5.75a6 6 0 0 1 0 8.5"/></svg>';
  if(icon==='⏹')return '<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false"><rect class="solid" x="6" y="6" width="8" height="8" rx="1.2"/></svg>';
  if(icon==='▶')return '<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path class="solid" d="m7 4.75 7 5.25-7 5.25z"/></svg>';
  return '<span aria-hidden="true">'+escapeHtml(icon)+'</span>';
}
function copyIconHtml(){return '<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false"><rect x="7" y="3.5" width="8.5" height="10" rx="1.5"></rect><path d="M12.5 16.5H5.8A2.3 2.3 0 0 1 3.5 14.2V7.8"></path></svg>';}
function copyButtonHtml(){return '<button type="button" class="message-copy" data-action="copy-message" title="复制回答" aria-label="复制回答">'+copyIconHtml()+'</button>';}
function speechButtonHtml(){return '<button type="button" class="message-speak" data-action="speak-message" title="播放回答" aria-label="播放回答">'+speechIconHtml('🔊')+'</button>';}
function assistantActionsHtml(){return '<div class="message-actions">'+copyButtonHtml()+speechButtonHtml()+'</div>';}
function setSpeechButton(button,icon,title,label=''){if(!button)return;button.innerHTML=speechIconHtml(icon);button.title=title;button.setAttribute('aria-label',label||title);button.classList.toggle('speaking',icon==='⏹');}
function likelyCompatibilityApp(){
  const ua=navigator.userAgent||'';
  let framed=false;try{framed=window.top!==window.self;}catch(error){framed=true;}
  const embeddedUa=/\bwv\b|;\s*wv\)|WebView|XingHudong|miniProgram|MicroMessenger|WeChat|DingTalk|Lark|Feishu/i.test(ua);
  const iosWebView=/(iPhone|iPad|iPod)/i.test(ua)&&/AppleWebKit/i.test(ua)&&!/Safari/i.test(ua);
  const standalone=Boolean(navigator.standalone);
  return framed||embeddedUa||iosWebView||standalone;
}
function directTtsIsSafe(text){
  // Keep the URL comfortably below common WebView/proxy request-line limits.
  return String(text||'').length<=520&&encodeURIComponent(String(text||'')).length<=1900;
}
function ensureSpeechAudio(){
  if(speechState.audio&&speechState.audio.isConnected)return speechState.audio;
  const audio=document.createElement('audio');
  audio.preload='none';audio.controls=false;audio.volume=1;audio.playbackRate=1;
  audio.setAttribute('playsinline','');audio.setAttribute('webkit-playsinline','');audio.setAttribute('aria-hidden','true');
  audio.style.cssText='position:fixed;left:-10000px;top:0;width:1px;height:1px;opacity:0;pointer-events:none;';
  (document.body||document.documentElement).appendChild(audio);speechState.audio=audio;return audio;
}
function clearSpeechAudio(){
  const audio=speechState.audio;
  if(audio){audio.pause();audio.removeAttribute('src');try{audio.load();}catch(error){}}
  if(speechState.audioUrl){URL.revokeObjectURL(speechState.audioUrl);}
  speechState.audioUrl='';speechState.audioText='';
}
function resetSpeechForFallback(button){
  clearSpeechAudio();speechState.button=button;speechState.speaking=false;speechState.loading=false;speechState.mode=null;speechState.request=null;
}
function stopSpeech(){
  speechState.runId+=1;
  if(speechState.request){speechState.request.abort();speechState.request=null;}
  if('speechSynthesis' in window) window.speechSynthesis.cancel();
  clearSpeechAudio();
  setSpeechButton(speechState.button,'🔊','播放回答');
  speechState.button=null;speechState.speaking=false;speechState.loading=false;speechState.mode=null;
}
function speechTextChunks(text,maxLength=220){
  const normalized=String(text||'').replace(/```[\s\S]*?```/g,'代码内容略').replace(/\s+/g,' ').trim();
  if(!normalized)return [];
  const chunks=[];let remaining=normalized;
  while(remaining.length>maxLength){
    let cut=-1;
    for(const mark of ['。','！','？','；','。','!','?',';', '，',',',' ']){const index=remaining.lastIndexOf(mark,maxLength);if(index>cut)cut=index;}
    if(cut<80)cut=maxLength;
    chunks.push(remaining.slice(0,cut+1).trim());remaining=remaining.slice(cut+1).trim();
  }
  if(remaining)chunks.push(remaining);
  return chunks;
}
function browserSpeechSupported(){return 'speechSynthesis' in window&&'SpeechSynthesisUtterance' in window;}
function startBrowserSpeech(button,text,runId){
  const chunks=speechTextChunks(text);if(!chunks.length){toast('没有可播放的回答内容');return;}
  const voices=window.speechSynthesis.getVoices();
  const chinese=voices.filter(item=>/^zh/i.test(item.lang));
  const voice=chinese.find(item=>/(Xiaoxiao|Xiaoyi|Yunxi|Yunyang|Microsoft|Neural)/i.test(item.name))||chinese.find(item=>/^zh[-_]CN/i.test(item.lang))||chinese[0];
  speechState.button=button;speechState.speaking=true;speechState.loading=false;speechState.mode='browser';
  setSpeechButton(button,'⏹','停止播放','停止播放');
  let index=0;
  const finish=()=>{if(runId!==speechState.runId)return;stopSpeech();};
  const playNext=()=>{
    if(runId!==speechState.runId)return;
    if(index>=chunks.length){finish();return;}
    const utterance=new SpeechSynthesisUtterance(chunks[index++]);
    utterance.lang=voice?.lang||'zh-CN';utterance.rate=0.94;utterance.pitch=0.98;utterance.volume=1;if(voice)utterance.voice=voice;
    utterance.onend=playNext;utterance.onerror=finish;window.speechSynthesis.speak(utterance);
  };
  playNext();
}
async function playCompatibilityAudio(button,text,runId){
  const audio=ensureSpeechAudio();clearSpeechAudio();
  speechState.button=button;speechState.loading=true;speechState.speaking=true;speechState.mode='audio-loading';
  setSpeechButton(button,'⏹','停止播放','停止播放');
  audio.preload='auto';audio.onended=()=>{if(runId===speechState.runId)stopSpeech();};
  audio.onerror=()=>{if(runId!==speechState.runId)return;audio.onerror=null;clearSpeechAudio();speechState.speaking=false;speechState.loading=false;speechState.mode=null;setSpeechButton(button,'▶','再次播放','再次播放');toast('兼容应用未能加载语音，请再次点击按钮');};
  audio.src=`/api/tts?text=${encodeURIComponent(text)}`;audio.load();
  try{
    // Call play immediately, before awaiting a fetch, while the WebView still
    // considers this call part of the user's tap gesture.
    await Promise.resolve(audio.play());
    if(runId!==speechState.runId)return;
    speechState.loading=false;speechState.speaking=true;speechState.mode='audio';speechState.audioText=text;
  }catch(error){
    if(runId===speechState.runId){clearSpeechAudio();speechState.speaking=false;speechState.loading=false;speechState.mode=null;setSpeechButton(button,'▶','再次播放','再次播放');}
    throw error;
  }
}
async function playServerAudio(button,text,runId){
  const audio=ensureSpeechAudio();
  if(speechState.audioText===text&&speechState.button===button&&audio.src){
    try{await Promise.resolve(audio.play());speechState.speaking=true;speechState.loading=false;speechState.mode='audio';setSpeechButton(button,'⏹','停止播放','停止播放');return;}
    catch(error){setSpeechButton(button,'▶','再次播放','再次播放');throw error;}
  }
  clearSpeechAudio();speechState.button=button;speechState.loading=true;speechState.mode='audio-loading';setSpeechButton(button,'…','正在准备语音','正在准备语音');
  const controller=new AbortController();speechState.request=controller;
  let response;
  try{
    response=await fetch('/api/tts',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',signal:controller.signal,body:JSON.stringify({text})});
  }finally{
    if(speechState.request===controller)speechState.request=null;
  }
  if(!response.ok){let detail='语音服务暂时不可用';try{const data=await response.json();detail=data.error||detail;}catch(error){}throw new Error(detail);}
  const blob=await response.blob();
  if(runId!==speechState.runId)return;
  const url=URL.createObjectURL(blob);audio.src=url;audio.preload='auto';audio.volume=1;audio.playbackRate=1;audio.load();
  speechState.audioUrl=url;speechState.audioText=text;speechState.button=button;speechState.loading=false;speechState.mode='audio-ready';
  audio.onended=()=>{if(runId===speechState.runId)stopSpeech();};
  audio.onerror=()=>{if(runId!==speechState.runId)return;audio.onerror=null;clearSpeechAudio();speechState.speaking=false;speechState.loading=false;speechState.mode=null;setSpeechButton(button,'▶','再次播放','再次播放');toast('语音音频播放失败，请再次点击按钮');};
  try{await Promise.resolve(audio.play());speechState.speaking=true;speechState.mode='audio';setSpeechButton(button,'⏹','停止播放','停止播放');}
  catch(error){setSpeechButton(button,'▶','再次播放','再次播放');speechState.mode='audio-ready';throw error;}
}
async function speakMessage(button){
  const bubble=button.closest('.message')?.querySelector('.bubble');const text=bubble?.textContent?.trim();
  if(!text){toast('没有可播放的回答内容');return;}
  if(speechState.button===button&&speechState.mode==='audio-ready'){const runId=speechState.runId;try{await playServerAudio(button,text,runId);}catch(error){toast('语音已准备好，请再次点击按钮播放');}return;}
  if(speechState.button===button&&(speechState.speaking||speechState.loading)){stopSpeech();return;}
  stopSpeech();const runId=speechState.runId;
  try{
    if(likelyCompatibilityApp()&&directTtsIsSafe(text)){
      try{await playCompatibilityAudio(button,text,runId);return;}
      catch(error){if(runId!==speechState.runId)return;resetSpeechForFallback(button);}
    }
    await playServerAudio(button,text,runId);
  }catch(error){
    if(runId!==speechState.runId)return;
    if(browserSpeechSupported()){toast('云端语音暂不可用，切换为浏览器语音');startBrowserSpeech(button,text,runId);}
    else{resetSpeechForFallback(button);toast(error.message||'当前环境不支持语音播放');}
  }
}
function attachmentIconHtml(attachment, imageClass='attachment-icon'){
  if(attachment?.kind==='image' && attachment.mime_type && attachment.file_base64){
    const src=`data:${attachment.mime_type};base64,${attachment.file_base64}`;
    return `<img class="${imageClass} attachment-thumb" src="${src}" alt="" loading="lazy">`;
  }
  return `<span class="${imageClass}" aria-hidden="true">📎</span>`;
}
function attachmentHtml(attachment){if(!attachment)return '';return `<div class="message-attachment">${attachmentIconHtml(attachment,'attachment-icon')}<span>${escapeHtml(attachment.file_name)}</span></div>`;}
function messageHtml(role, content, sources=[], attachment=null){const isAssistant=role==='assistant';return `<article class="message ${isAssistant?'ai':'user'}"><div class="badge">${messageAvatar(role)}</div><div class="message-content"><div class="bubble${isAssistant?' markdown-content':''}">${isAssistant?markdownToHtml(content):escapeHtml(content)}</div>${!isAssistant?attachmentHtml(attachment):''}${isAssistant?assistantActionsHtml():''}</div></article>`;}
const CHAT_FILE_MAX_BYTES = 10 * 1024 * 1024;
const CHAT_IMAGE_MIME_TYPES = {'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp'};
const CHAT_TEXT_EXTENSIONS = ['.txt','.md','.markdown','.csv','.json','.log','.docx','.pdf'];
function renderAttachmentPreview(){
  const preview=document.querySelector('#attachmentPreview');
  if(!preview)return;
  const attachment=state.pendingAttachment;
  preview.innerHTML=attachment?`<div class="attachment-chip">${attachmentIconHtml(attachment)}<span class="attachment-name" title="${escapeHtml(attachment.file_name)}">${escapeHtml(attachment.file_name)}</span><small>${attachment.kind==='image'?'已添加图片':'已添加为参考'}</small><button type="button" class="attachment-remove" aria-label="移除附件" title="移除附件">×</button></div>`:'';
  preview.classList.toggle('has-attachment',Boolean(attachment));
  preview.querySelector('.attachment-remove')?.addEventListener('click',clearAttachment);
}
function clearAttachment(){state.pendingAttachment=null;const fileInput=document.querySelector('#fileInput');if(fileInput)fileInput.value='';renderAttachmentPreview();}
async function handleAttachmentSelection(file){
  if(!file)return;
  const suffix=`.${file.name.split('.').pop()?.toLowerCase()||''}`;
  const isImage=Object.prototype.hasOwnProperty.call(CHAT_IMAGE_MIME_TYPES,suffix);
  if(!isImage && !CHAT_TEXT_EXTENSIONS.includes(suffix)){toast('暂仅支持 TXT、Markdown、CSV、JSON、LOG、DOCX、PDF、PNG、JPG、GIF 和 WEBP 文件');return;}
  if(file.size>CHAT_FILE_MAX_BYTES){toast('文件不能超过 10 MB');return;}
  try{
    const dataUrl=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result||''));reader.onerror=()=>reject(new Error('文件读取失败'));reader.readAsDataURL(file);});
    const comma=dataUrl.indexOf(',');
    if(comma<0)throw new Error('文件编码异常');
    const mimeType=isImage ? (CHAT_IMAGE_MIME_TYPES[suffix] || file.type) : (file.type || 'application/octet-stream');
    state.pendingAttachment={file_name:file.name,file_base64:dataUrl.slice(comma+1),mime_type:mimeType,kind:isImage?'image':'text'};
    renderAttachmentPreview();
    toast(`已添加“${file.name}”，发送后将${isImage?'交给视觉模型参考':'作为回答参考'}`);
  }catch(error){toast(error.message||'文件读取失败');}
}
function pinAssistantIdentity(question, answer){return asksAboutModelIdentity(question)?'我是星魔 AI。有什么我可以帮你？':answer;}
function asksAboutModelIdentity(question){return /(?:\u4f60|\u60a8)(?:\u73b0\u5728)?(?:\u662f|\u5c5e\u4e8e)(?:\u4ec0\u4e48|\u54ea\u79cd|\u54ea\u4e2a|\u5565)(?:\u5927\u8bed\u8a00|\u5927|\u8bed\u8a00)?\u6a21\u578b|(?:\u4f60|\u60a8)(?:\u73b0\u5728)?(?:\u5e95\u5c42|\u540e\u53f0|\u771f\u5b9e|\u5b9e\u9645)(?:\u7528\u7684|\u4f7f\u7528\u7684|\u91c7\u7528\u7684)?(?:\u662f)?(?:\u54ea\u5bb6|\u4ec0\u4e48|\u54ea\u79cd|\u54ea\u4e2a|\u5565)(?:\u54c1\u724c|\u5382\u5546|\u516c\u53f8\u7684)?\u6a21\u578b|(?:\u4f60|\u60a8)(?:\u73b0\u5728)?(?:\u7528|\u4f7f\u7528|\u91c7\u7528)(?:\u4e86|\u7684)?\u662f?(?:\u4ec0\u4e48|\u54ea\u79cd|\u54ea\u4e2a|\u5565)(?:\u5927\u8bed\u8a00|\u5927|\u8bed\u8a00)?\u6a21\u578b|(?:\u5e95\u5c42|\u540e\u53f0|\u771f\u5b9e|\u5b9e\u9645).{0,16}\u6a21\u578b|\u6a21\u578b(?:\u540d\u79f0|\u540d\u5b57)|(?:\u4ec0\u4e48|\u54ea\u79cd|\u54ea\u4e2a|\u5565).{0,10}\u6a21\u578b|model.{0,24}(?:you|your)|(?:what|which).{0,12}model/i.test(question); }
async function sendMessage(){
  const input=document.querySelector('#prompt'); const message=input.value.trim(); if(!message)return;
  const attachment=state.pendingAttachment;
  input.value=''; clearAttachment(); document.querySelector('#send').disabled=true;
  let list=document.querySelector('.message-list');
  if(!list){document.querySelector('#chatContent').innerHTML='<div class="message-list"></div>';list=document.querySelector('.message-list');}
  list.insertAdjacentHTML('beforeend',messageHtml('user',message,[],attachment));
  list.insertAdjacentHTML('beforeend',`<article class="message ai" id="assistantPending"><div class="badge">${messageAvatar('assistant')}</div><div class="message-content"><div class="bubble markdown-content"><span class="typing"><i></i><i></i><i></i></span></div></div></article>`);
  document.querySelector('#chatScroll').scrollTop=999999;
  try {
    const response=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',body:JSON.stringify({conversation_id:state.conversationId,message,attachment,mode:state.chatMode,timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,locale:navigator.language})});
    if(!response.ok){let detail='对话服务暂不可用';try{const data=await response.json();detail=data.message||(typeof data.error==='string'?data.error:data.error?.message)||detail;if(data.guest)state.guestRemaining=Number(data.guest.remaining||0);}catch{}throw new Error(detail);}
    const guestRemaining=response.headers.get('X-Guest-Messages-Remaining');
    if(guestRemaining!==null){state.guestRemaining=Number(guestRemaining);document.querySelector('.composer-note').textContent=`访客还可发送 ${state.guestRemaining} 条消息 · 注册登录后永久免费无限使用`;}
    state.conversationId=response.headers.get('X-Conversation-Id')||state.conversationId;
    let buffer='',answer='',sources=[]; const target=document.querySelector('#assistantPending .bubble');
    const consumeEvent=event=>{const eventName=(event.split(/\r?\n/).find(line=>line.startsWith('event: '))||'').slice(7);const dataLine=event.split(/\r?\n/).find(line=>line.startsWith('data: '));if(!dataLine)return;try{const data=JSON.parse(dataLine.slice(6));if(eventName==='status'&&data.message&&!answer){target.innerHTML=`<span class=\"tool-status\">${escapeHtml(data.message)}</span>`;}if(data.delta){answer+=data.delta;target.innerHTML=markdownToHtml(answer);document.querySelector('#chatScroll').scrollTop=999999;}if(data.sources){sources=data.sources;}}catch{}};
    const consumeChunk=chunk=>{buffer+=chunk;const events=buffer.split(/\r?\n\r?\n/);buffer=events.pop()||'';events.forEach(consumeEvent);};
    if(response.body&&typeof response.body.getReader==='function'){
      const reader=response.body.getReader(); const decoder=new TextDecoder();
      while(true){const {value,done}=await reader.read();if(done)break;consumeChunk(decoder.decode(value,{stream:true}));}
      consumeChunk(decoder.decode());
    }else{
      // Older embedded WebViews may expose fetch but not ReadableStream/getReader.
      consumeChunk(await response.text());
    }
    if(buffer.trim())consumeEvent(buffer);
    answer=pinAssistantIdentity(message,answer);target.innerHTML=markdownToHtml(answer);
    const assistantContent=document.querySelector('#assistantPending .message-content');
    if(answer.trim())assistantContent?.insertAdjacentHTML('beforeend',assistantActionsHtml());
    // Source metadata remains available to the model and persistence layer but is intentionally hidden from chat replies.
  } catch (error) { document.querySelector('#assistantPending .bubble').textContent=error.message||'对话服务暂不可用'; }
  document.querySelector('#assistantPending')?.removeAttribute('id'); if(state.user){await loadConversations();const history=document.querySelector('#conversationList');if(history){history.innerHTML=conversationList();document.querySelectorAll('[data-conversation]').forEach(button=>button.addEventListener('click',()=>openConversation(button.dataset.conversation)));}} else {const note=document.querySelector('.composer-note');if(state.guestRemaining<=0){note.innerHTML='访客额度已用完，请 <button class="inline-link" data-route="/login">注册 / 登录</button> 后继续使用';bindRoutes();}}
}

async function copyText(value, successMessage='已复制到剪贴板'){
  const text=String(value);
  let copied=false;
  // Prefer the modern Clipboard API, but do not stop if a browser denies it.
  if(navigator.clipboard&&window.isSecureContext){try{await navigator.clipboard.writeText(text);copied=true;}catch(error){}}
  // HTTP, embedded browsers, and some permission policies need this fallback.
  if(!copied){const input=document.createElement('textarea');input.value=text;input.setAttribute('readonly','');input.style.cssText='position:fixed;left:-9999px;top:0;opacity:0';document.body.appendChild(input);input.focus();input.select();try{copied=document.execCommand('copy');}catch(error){copied=false;}input.remove();}
  if(copied){toast(successMessage);return true;}
  window.prompt('浏览器未允许自动复制，请手动复制下面的内容',text);return false;
}
function showCreatedKey(token){
  document.querySelector('.secret-modal-backdrop')?.remove();
  const el=document.createElement('div');
  el.className='secret-modal-backdrop';
  el.innerHTML=`<section class="secret-modal" role="dialog" aria-modal="true" aria-labelledby="secretModalTitle">
    <button class="secret-modal-close" type="button" aria-label="关闭">×</button>
    <h2 id="secretModalTitle">API 访问密钥已创建</h2>
    <p>请将此 API 访问密钥保存在安全且易于访问的地方。出于安全原因，之后将无法在 API 密钥管理页面再次查看完整密钥。</p>
    <div class="secret-modal-key"><input value="${escapeHtml(token)}" readonly aria-label="完整 API 访问密钥"><button class="button" type="button" data-copy-value="${escapeHtml(token)}">复制</button></div>
    <p class="secret-modal-warning"><strong>提示：</strong>不要与他人共享你的 API 访问密钥，也不要将其暴露在浏览器或其他客户端代码中。</p>
  </section>`;
  document.body.appendChild(el);
  const close=()=>el.remove();
  el.querySelector('.secret-modal-close').addEventListener('click',close);
  // The modal is appended to document.body rather than #app, so it needs its
  // own listener instead of relying on the #app-level delegated copy handler.
  el.querySelector('[data-copy-value]').addEventListener('click',async(event)=>{
    event.preventDefault();
    await copyText(event.currentTarget.dataset.copyValue, '完整 API 访问密钥已复制');
  });
  el.addEventListener('click',event=>{if(event.target===el)close();});
}
function consoleNav(active){return `<aside class="console-nav"><div class="nav-heading">星魔控制台</div><button class="${active==='dashboard'?'active':''}" data-console="dashboard">概览</button><button class="${active==='knowledge'?'active':''}" data-console="knowledge">企业知识库</button><button class="${active==='keys'?'active':''}" data-console="keys">API 密钥</button><button class="${active==='conversations'?'active':''}" data-console="conversations">对话记录</button><button class="${active==='settings'?'active':''}" data-console="settings">模型通道</button></aside>`;}
function bindConsole(){document.querySelectorAll('[data-console]').forEach(button=>button.addEventListener('click',()=>renderAdmin(button.dataset.console)));}
async function renderAdmin(section='dashboard'){const content=section==='dashboard'?await dashboardView():section==='knowledge'?await knowledgeView():section==='keys'?await keysView():section==='conversations'?await conversationsView():await settingsView();shell(`<section class="console">${consoleNav(section)}<section class="console-content">${content}</section></section>`);bindConsole();if(section==='knowledge')bindKnowledge();if(section==='keys')bindKeyForm();if(section==='settings')bindSettingsForm();}
async function dashboardView(){const data=await api('/api/dashboard');return `<div class="page-heading"><div><h1>运营概览</h1><p>星魔服务运行稳定，当前展示数据来自本地演示环境。</p></div><button class="button primary" data-console="keys">创建 API Key</button></div><section class="metrics">${data.metrics.map(metric=>`<article class="metric"><div class="metric-label">${metric.label}</div><div class="metric-value">${metric.value}</div><div class="metric-delta ${metric.tone}">${metric.delta}</div></article>`).join('')}</section><section class="data-grid"><article class="panel"><div class="panel-head"><h2>近 7 日请求趋势</h2><span class="tag">网关正常</span></div><div class="panel-body"><div class="chart">${[42,65,48,78,70,91,84,98,75,59,83,68,94,88].map((n,i)=>`<span class="bar ${i>10?'highlight':''}" style="height:${n}%"></span>`).join('')}</div></div></article><article class="panel"><div class="panel-head"><h2>运行动态</h2><span style="color:#90969e;font-size:12px">实时</span></div><div class="panel-body"><div class="activity">${data.activity.map(item=>`<div class="activity-item"><i class="activity-dot ${item.status==='info'?'info':''}"></i><span>${item.text}</span><time>${item.time}</time></div>`).join('')}</div></div></article></section><section class="data-grid"><article class="panel"><div class="panel-head"><h2>对外 API</h2><button class="button small" data-route="/developer">查看文档</button></div><div class="panel-body"><div class="endpoint"><b class="method">POST</b><code>http://127.0.0.1:5178/v1/chat/completions</code></div><div class="info-list"><div><strong>公开模型名称</strong><span>xingmo-chat · 对外统一模型别名</span></div><div><strong>网关状态</strong><span>演示模式。生产环境接入 NewAPI 后不改变前端调用方式。</span></div></div></div></article><article class="panel"><div class="panel-head"><h2>交付边界</h2></div><div class="panel-body"><div class="info-list"><div><strong>对外展示</strong><span>星魔前台、星魔后台、星魔 API 文档</span></div><div><strong>内部基础设施</strong><span>NewAPI、模型通道、物理机推理服务</span></div></div></div></article></section>`;}
async function keysView(){state.keys=await api('/api/keys');return `<div class="page-heading"><div><h1>API 访问密钥</h1><p>创建给合作方使用的星魔访问凭证。完整密钥只在创建或重新生成成功时显示一次，已有密钥只能查看前缀，无法从服务器恢复。</p></div><button id="createKey" class="button primary">创建密钥</button></div><article class="panel"><div class="table-wrap"><table class="table"><thead><tr><th>名称</th><th>访问密钥前缀</th><th>每日额度</th><th>今日用量</th><th>状态</th><th>创建时间</th><th>操作</th></tr></thead><tbody>${state.keys.map(key=>`<tr><td>${escapeHtml(key.name)}</td><td><code>${escapeHtml(key.token_prefix)}</code></td><td>${Number(key.daily_limit).toLocaleString()} Token</td><td>${Number(key.used_today).toLocaleString()} Token</td><td><span class="tag ${key.enabled?'':'gray'}">${key.enabled?'已启用':'已禁用'}</span></td><td>${escapeHtml(key.created_at)}</td><td>${state.user&&(String(key.owner_user_id)===String(state.user.id)||state.user.username==='admin')?`<div class="key-actions"><button class="button small" data-edit-key="${escapeHtml(key.id)}">编辑名称</button><button class="button small danger" data-delete-key="${escapeHtml(key.id)}">删除</button><button class="button small" data-rotate-key="${escapeHtml(key.id)}">重新生成并复制</button></div>`:'仅显示前缀'}</td></tr>`).join('')}</tbody></table></div><p class="knowledge-note">重新生成会立即使旧密钥失效，并把今日用量清零；请在弹窗中复制新密钥。</p></article>`;}
function bindKeyForm(){document.querySelector('#createKey').addEventListener('click',async()=>{const name=prompt('请输入密钥名称','合作方 Key');if(name===null)return;try{const response=await api('/api/keys',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,daily_limit:10000})});showCreatedKey(response.token);await renderAdmin('keys');}catch(error){toast(error.message||'创建密钥失败');}});document.querySelectorAll('[data-edit-key]').forEach(button=>button.addEventListener('click',async()=>{const key=state.keys.find(item=>String(item.id)===String(button.dataset.editKey));const name=prompt('请输入新的密钥名称',key?.name||'');if(name===null)return;if(!name.trim())return toast('密钥名称不能为空');try{await api(`/api/keys/${encodeURIComponent(button.dataset.editKey)}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:name.trim()})});toast('密钥名称已更新');await renderAdmin('keys');}catch(error){toast(error.message||'修改名称失败');}}));document.querySelectorAll('[data-delete-key]').forEach(button=>button.addEventListener('click',async()=>{const key=state.keys.find(item=>String(item.id)===String(button.dataset.deleteKey));if(!confirm(`确定删除密钥“${key?.name||''}”吗？删除后该密钥会立即失效。`))return;try{await api(`/api/keys/${encodeURIComponent(button.dataset.deleteKey)}`,{method:'DELETE'});toast('API 密钥已删除');await renderAdmin('keys');}catch(error){toast(error.message||'删除密钥失败');}}));document.querySelectorAll('[data-rotate-key]').forEach(button=>button.addEventListener('click',async()=>{if(!confirm('重新生成后 API 密钥将立即失效，确定继续吗？'))return;try{const response=await api(`/api/keys/${encodeURIComponent(button.dataset.rotateKey)}/rotate`,{method:'POST'});showCreatedKey(response.token);await renderAdmin('keys');}catch(error){toast(error.message||'重新生成密钥失败');}}));}
async function conversationsView(){const rows=await api('/api/conversations');return `<div class="page-heading"><div><h1>对话记录</h1><p>星魔对外聊天页面产生的会话会保存在本地演示数据库中。</p></div><button class="button" data-route="/chat">打开聊天页</button></div><article class="panel"><div class="table-wrap"><table class="table"><thead><tr><th>会话主题</th><th>创建时间</th><th>最近更新</th><th>操作</th></tr></thead><tbody>${rows.length?rows.map(row=>`<tr><td>${escapeHtml(row.title)}</td><td>${row.created_at}</td><td>${row.updated_at}</td><td><button class="button small" data-open-chat="${row.id}">查看</button></td></tr>`).join(''):'<tr><td colspan="4" style="text-align:center;color:#8c9299">尚无对话记录</td></tr>'}</tbody></table></div></article>`;}
async function knowledgeView(){const documents=await api('/api/knowledge/documents');return `<div class="page-heading"><div><h1>企业知识库</h1><p>导入公司资料后，星魔会在回答前检索相关内容，并将命中的资料作为上下文参考。</p></div><span class="tag">本地检索已启用</span></div><section class="knowledge-grid"><article class="panel"><div class="panel-head"><h2>导入资料</h2><span class="knowledge-hint">文本型资料</span></div><div class="panel-body"><div class="field"><label>资料名称</label><input id="knowledgeName" placeholder="例如：星魔产品介绍"></div><div class="field"><label>选择文件</label><input id="knowledgeFile" type="file" accept=".txt,.md,.csv,.json,.html,.docx"></div><div class="field"><label>资料正文</label><textarea id="knowledgeContent" class="knowledge-textarea" placeholder="粘贴公司介绍、产品手册、FAQ、案例或制度内容。也可以先选择 TXT、MD、CSV、JSON、HTML 或 DOCX 文件。"></textarea></div><button id="importKnowledge" class="button dark">导入知识库</button><p class="knowledge-note">支持 TXT、MD、CSV、JSON、HTML 和 Word DOCX；选择 DOCX 后服务端会自动提取正文并切块检索。单个文件不超过 10 MB。</p></div></article><article class="panel"><div class="panel-head"><h2>检索测试</h2><span class="knowledge-hint">回答前检索</span></div><div class="panel-body"><div class="field"><label>测试问题</label><input id="knowledgeQuery" placeholder="例如：星魔可以提供哪些服务？"></div><button id="searchKnowledge" class="button">开始检索</button><div id="knowledgeResults" class="knowledge-results"><p>导入资料后，可在这里验证资料是否能被命中。</p></div></div></article></section><article class="panel knowledge-documents"><div class="panel-head"><h2>已导入资料</h2><span>${documents.length} 份</span></div><div class="table-wrap"><table class="table"><thead><tr><th>资料名称</th><th>来源</th><th>切块数量</th><th>导入时间</th><th></th></tr></thead><tbody>${documents.length?documents.map(doc=>`<tr><td>${escapeHtml(doc.name)}</td><td>${escapeHtml(doc.source_type)}</td><td>${doc.chunk_count}</td><td>${doc.created_at}</td><td><button class="button small" data-document-delete="${doc.id}">删除</button></td></tr>`).join(''):'<tr><td colspan="5" style="text-align:center;color:#8c9299">暂未导入资料</td></tr>'}</tbody></table></div></article>`;}
function bindKnowledge(){
  const file = document.querySelector('#knowledgeFile');
  const name = document.querySelector('#knowledgeName');
  const content = document.querySelector('#knowledgeContent');
  let uploadBase64 = '';
  let uploadReady = true;

  file.addEventListener('change', () => {
    const selected = file.files?.[0];
    uploadBase64 = '';
    uploadReady = true;
    if (!selected) return;
    if (selected.size > 10 * 1024 * 1024) {
      file.value = '';
      content.value = '';
      toast('文件不能超过 10 MB');
      return;
    }
    if (!name.value) name.value = selected.name.replace(/\.[^.]+$/, '');
    const sourceType = (selected.name.split('.').pop() || 'text').toLowerCase();
    const reader = new FileReader();
    reader.onerror = () => {
      uploadReady = true;
      uploadBase64 = '';
      toast('文件读取失败，请重新选择文件');
    };
    if (sourceType === 'docx') {
      uploadReady = false;
      content.value = `已选择 Word 文档《${selected.name}》。正文会在导入时由服务器自动提取，不会把二进制内容写入这里。`;
      reader.onload = () => {
        uploadBase64 = String(reader.result || '').split(',', 2)[1] || '';
        uploadReady = true;
      };
      reader.readAsDataURL(selected);
      return;
    }
    reader.onload = () => { content.value = String(reader.result || ''); };
    reader.readAsText(selected, 'utf-8');
  });

  document.querySelector('#importKnowledge').addEventListener('click', async () => {
    const selected = file.files?.[0];
    const sourceType = (selected?.name.split('.').pop() || 'text').toLowerCase();
    if (sourceType === 'docx' && !uploadReady) return toast('Word 文档仍在读取，请稍候再导入');
    if (sourceType === 'docx' && !uploadBase64) return toast('Word 文档未读取成功，请重新选择文件');
    try {
      const payload = { name: name.value, content: sourceType === 'docx' ? '' : content.value, source_type: sourceType };
      if (sourceType === 'docx') {
        payload.file_name = selected.name;
        payload.file_base64 = uploadBase64;
      }
      const item = await api('/api/knowledge/documents', {
        method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload)
      });
      toast(`已导入《${item.name}》，生成 ${item.chunk_count} 个知识片段`);
      renderAdmin('knowledge');
    } catch (error) { toast(error.message || '资料导入失败'); }
  });
  document.querySelector('#searchKnowledge').addEventListener('click',async()=>{const query=document.querySelector('#knowledgeQuery').value.trim();if(!query)return toast('请输入测试问题');try{const results=await api('/api/knowledge/search',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({query})});const target=document.querySelector('#knowledgeResults');target.innerHTML=results.length?results.map(item=>`<article><b>${escapeHtml(item.name)} · 相关度 ${Number(item.score||0).toFixed(2)}</b><p>${escapeHtml(item.excerpt)}</p><p>命中：${escapeHtml((item.matched_terms||[]).join('、'))}</p></article>`).join(''):'<p>没有命中相关资料，请补充资料正文或换一个问题。</p>';}catch(error){toast(error.message||'检索失败');}});
  document.querySelectorAll('[data-document-delete]').forEach(button=>button.addEventListener('click',async()=>{await api(`/api/knowledge/documents/${button.dataset.documentDelete}`,{method:'DELETE'});toast('资料已删除');renderAdmin('knowledge');}));
}
async function settingsView(){const settings=await api('/api/settings');if(!settings.is_admin)return `<div class="page-heading"><div><h1>模型通道配置</h1><p>上游模型通道由管理员统一维护。</p></div></div><article class="panel"><div class="panel-body"><div class="notice">当前账号没有查看或测试上游服务配置的权限。</div></div></article>`;const isCustom=['custom','newapi'].includes(settings.upstream_mode);const publicBaseUrl=`${location.origin}/v1`;return `<div class="page-heading"><div><h1>模型通道配置</h1><p>这里配置的是星魔连接上游模型的通道；保存后，星魔聊天和对外 API 都会使用当前生效通道。</p></div><span class="tag ${isCustom?'':'gray'}">当前：${isCustom?'自定义通道':'演示模式'}${isCustom?(settings.channel_source==='global'?'（继承全局默认通道）':'（本账号配置）'):''}</span></div><section class="setting-grid"><article class="panel"><div class="panel-head"><h2>上游模型通道</h2><span class="knowledge-hint">密钥仅保存在服务端</span></div><div class="panel-body"><div class="field"><label>运行模式</label><select id="upstreamMode"><option value="demo" ${isCustom?'':'selected'}>演示模式（本地模拟回复）</option><option value="custom" ${isCustom?'selected':''}>自定义模型通道</option></select><p class="knowledge-note">演示模式不调用真实模型；自定义模式会调用下面填写的上游服务。</p></div><div class="field"><label>上游协议</label><select id="upstreamProtocol"><option value="openai" ${settings.upstream_protocol==='anthropic'?'':'selected'}>OpenAI Chat Completions 兼容</option><option value="anthropic" ${settings.upstream_protocol==='anthropic'?'selected':''}>Anthropic Messages 兼容</option></select><p class="knowledge-note">OpenAI 会请求 <code>/v1/chat/completions</code>；Anthropic 会请求 <code>/v1/messages</code>。</p></div><div class="field"><label>上游 Base URL</label><input id="upstreamBase" value="${escapeHtml(settings.upstream_base_url||'')}" placeholder="例如 https://api.example.com/v1"><p class="knowledge-note">填写模型供应商或客户自部署模型的接口根地址，不要填写完整的聊天路径。</p></div><div class="field"><label>上游 API Key</label><input id="upstreamKey" type="password" value="" placeholder="${settings.has_api_key?'已保存；留空则不修改':'填写模型服务的 API Key'}"><p class="knowledge-note">这是星魔访问上游模型的密钥，不是给合作方调用星魔的 API 访问密钥。</p></div><div class="field"><label>上游模型名称</label><input id="upstreamModel" value="${escapeHtml(settings.upstream_model||'')}" placeholder="例如 gpt-4o-mini / claude-sonnet"><p class="knowledge-note">填写上游服务真实模型 ID；对外仍统一使用 <code>xingmo-chat</code>。</p></div><div class="field" style="margin-top:6px"><label style="display:flex;gap:8px;align-items:center;cursor:pointer"><input type="checkbox" id="exposeModels" ${settings.expose_real_models?'checked':''} style="width:auto;height:auto;margin:0"> 对外 /v1/models 暴露真实模型名（关闭则仅返回 xingmo-chat）</label></div><p class="knowledge-note">测试按钮使用上方表单的当前内容；API Key 留空则沿用已保存的那把。保存后才对聊天与对外 API 生效。</p><div class="field"><button id="fetchModels" type="button" class="button">测试连接并列出模型</button></div><div id="modelFetchResult" class="knowledge-results"><p>点击测试按钮，从当前上游通道真实拉取模型列表。</p></div><button id="saveSettings" class="button dark">保存并启用</button></div></article><article class="panel"><div class="panel-head"><h2>对外调用信息</h2><span class="knowledge-hint">给合作方使用</span></div><div class="panel-body"><div class="field"><label>对外 Base URL</label><div class="copy-field"><input value="${escapeHtml(publicBaseUrl)}" readonly><button type="button" class="button small" data-copy-value="${escapeHtml(publicBaseUrl)}">复制</button></div></div><div class="field"><label>对外协议</label><input value="OpenAI Chat Completions 兼容" readonly><p class="knowledge-note">请求地址：<code>/v1/chat/completions</code>；认证方式：<code>Authorization: Bearer 星魔 API 访问密钥</code>。</p></div><div class="field"><label>对外模型名称</label><div class="copy-field"><input value="xingmo-chat" readonly><button type="button" class="button small" data-copy-value="xingmo-chat">复制</button></div></div><div class="notice">上游模型通道和对外调用信息是两套配置：上游由星魔服务端连接；合作方只需要使用对外 Base URL、星魔 API 访问密钥和 <strong>xingmo-chat</strong>。</div></div></article></section>`;}
function bindSettingsForm(){document.querySelector('#saveSettings').addEventListener('click',async()=>{try{const response=await api('/api/settings',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({upstream_base_url:document.querySelector('#upstreamBase').value,upstream_api_key:document.querySelector('#upstreamKey').value,upstream_model:document.querySelector('#upstreamModel').value,upstream_protocol:document.querySelector('#upstreamProtocol').value,upstream_mode:document.querySelector('#upstreamMode').value,expose_real_models:document.querySelector('#exposeModels')?document.querySelector('#exposeModels').checked:false})});toast(response.upstream_mode==='custom'?'模型通道已保存并启用':'已切换为本地演示模式');renderAdmin('settings');}catch(error){toast(error.message||'保存配置失败');}});const fetchBtn=document.querySelector('#fetchModels');if(fetchBtn){fetchBtn.addEventListener('click',async()=>{const target=document.querySelector('#modelFetchResult');if(!target)return;target.innerHTML='<p>正在从上游拉取模型列表…</p>';try{const res=await api('/api/models/fetch',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({upstream_mode:document.querySelector('#upstreamMode').value,upstream_protocol:document.querySelector('#upstreamProtocol').value,upstream_base_url:document.querySelector('#upstreamBase').value,upstream_api_key:document.querySelector('#upstreamKey').value,upstream_model:document.querySelector('#upstreamModel').value})});if(res.ok&&res.models){target.innerHTML=res.models.length?res.models.map(m=>`<article><b>${escapeHtml(m)}</b></article>`).join(''):'<p>上游未返回模型。</p>';}else{target.innerHTML=`<p>${escapeHtml(res.message||'拉取失败')}</p>`;}}catch(e){target.innerHTML=`<p>${escapeHtml(e.message||'拉取失败，请检查网络或上游配置。')}</p>`;}});}}
async function renderDeveloper(){shell(`<section class="console"><aside class="console-nav"><div class="nav-heading">开发者中心</div><button class="active">API 接入</button><button>调用示例</button><button>错误码</button></aside><section class="console-content"><div class="page-heading"><div><h1>星魔 API</h1><p>OpenAI 兼容接口。合作方只需要替换 Base URL、API Key 和模型名称即可接入。</p></div><span class="tag">兼容 OpenAI</span></div><section class="api-layout"><div><article class="panel"><div class="panel-head"><h2>创建对话补全</h2><span class="method">POST</span></div><div class="endpoint"><b class="method">POST</b><code>/v1/chat/completions</code></div><pre class="code">curl <b>http://127.0.0.1:5178/v1/chat/completions</b> \\
  -H <em>"Authorization: Bearer YOUR_XINGMO_KEY"</em> \\
  -H <em>"Content-Type: application/json"</em> \\
  -d '{
    "model": <em>"xingmo-chat"</em>,
    "stream": true,
    "messages": [{"role":"user","content":"你好，介绍一下星魔"}]
  }'</pre></article><article class="panel" style="margin-top:16px"><div class="panel-head"><h2>接口约定</h2></div><div class="panel-body"><div class="info-list"><div><strong>认证</strong><span>在 Authorization Header 中使用 Bearer Token。</span></div><div><strong>模型别名</strong><span>始终传入 xingmo-chat。该别名会在服务端映射到内部模型通道。</span></div><div><strong>流式输出</strong><span>设置 stream=true 后以 SSE 返回，响应中的 model 字段保持为 xingmo-chat。</span></div></div></div></article></div><aside class="panel"><div class="panel-head"><h2>接入信息</h2></div><div class="panel-body"><div class="info-list"><div><strong>Base URL</strong><span>http://127.0.0.1:5178/v1</span></div><div><strong>默认模型</strong><span>xingmo-chat</span></div><div><strong>协议</strong><span>OpenAI Chat Completions</span></div><div><strong>安全边界</strong><span>不返回内部 NewAPI、真实模型或物理机服务地址。</span></div></div></div></aside></section></section></section>`);}
function toast(message){const el=document.createElement('div');el.className='toast';el.textContent=message;document.body.appendChild(el);setTimeout(()=>el.remove(),4000);}
async function render(){
  try { const res = await fetch('/api/auth/me', {credentials:'same-origin'}); const data = await res.json(); state.user = data.user || null; if(data.guest){state.guestRemaining=Number(data.guest.remaining);state.guestLimit=Number(data.guest.limit||100);} }
  catch(e){ state.user = null; }
  if(state.user && (state.route==='/login'||state.route==='/')) state.route='/chat';
  if(!state.user && state.route==='/') state.route='/chat';
  if(state.route==='/chat')return renderChat();
  if(state.route==='/login')return renderLogin();
  if(state.route==='/reset-password')return renderResetPassword();
  if(state.route==='/admin'||state.route==='/developer'){if(!state.user){state.route='/login';return renderLogin();}return state.route==='/admin'?renderAdmin():renderDeveloper();}
  return renderChat();
}
async function doLogout(){ try{ await fetch('/api/auth/logout',{method:'POST',credentials:'same-origin'}); }catch(e){} state.user=null; state.route='/login'; render(); }
async function renderLogin(){
  app.innerHTML = `<main class="auth-shell"><div class="auth-card"><div class="auth-brand">${logo}<span>星魔<small>STARDEVIL</small></span></div><h1>登录星魔</h1><div class="auth-tabs"><button data-tab="login" class="active" type="button">登录</button><button data-tab="register" type="button">手机号注册</button></div><form id="authForm" class="auth-form"></form><p class="auth-hint">手机号注册需完成短信验证。忘记密码请使用已绑定的手机号重置。</p><button class="button" data-route="/chat" style="width:100%;margin-top:10px">先体验访客聊天</button></div></main>`;
  bindRoutes();
  let mode = 'login';
  let countdownTimer = null;
  const form = document.querySelector('#authForm');
  const tabs = [...document.querySelectorAll('.auth-tabs button')];
  const verificationFields = (passwordLabel, buttonLabel) => `<div class="field"><label>手机号</label><input id="authPhone" inputmode="numeric" maxlength="11" placeholder="请输入中国大陆手机号" autocomplete="tel" required></div><div class="field"><label>短信验证码</label><div style="display:flex;gap:8px"><input id="authCode" inputmode="numeric" maxlength="6" placeholder="请输入6位验证码" autocomplete="one-time-code" required style="min-width:0;flex:1"><button id="sendCode" class="button" type="button" style="white-space:nowrap;padding:0 13px">获取验证码</button></div></div><div class="field"><label>${passwordLabel}</label><input id="authPass" type="password" placeholder="至少8位，含大小写、数字和特殊字符" autocomplete="new-password" minlength="8" required></div><div class="field"><label>确认密码</label><input id="authPassConfirm" type="password" placeholder="再次输入密码" autocomplete="new-password" minlength="8" required></div><button id="authSubmit" class="button dark" type="submit" style="margin-top:6px">${buttonLabel}</button>`;
  const renderForm = () => {
    if (mode === 'login') {
      form.innerHTML = `<div class="field"><label>用户名 / 手机号</label><input id="authUser" placeholder="请输入用户名或手机号" autocomplete="username" required></div><div class="field"><label>密码</label><input id="authPass" type="password" placeholder="请输入密码" autocomplete="current-password" required></div><div style="text-align:right;margin-top:-4px"><button class="inline-link" id="openReset" type="button">忘记密码？</button></div><button id="authSubmit" class="button dark" type="submit" style="margin-top:10px">登录</button>`;
      document.querySelector('#openReset').addEventListener('click', () => navigate('/reset-password'));
      return;
    }
    form.innerHTML = verificationFields('设置密码', '注册并登录');
    document.querySelector('#sendCode').addEventListener('click', async () => {
      const phone = document.querySelector('#authPhone').value.trim();
      if (!/^1[3-9]\d{9}$/.test(phone)) return toast('请输入有效的中国大陆手机号');
      const button = document.querySelector('#sendCode');
      button.disabled = true;
      try {
        const response = await fetch('/api/auth/send-code', {method:'POST', headers:{'Content-Type':'application/json'}, credentials:'same-origin', body:JSON.stringify({phone, purpose:'register'})});
        const data = await response.json().catch(() => ({}));
        if (!response.ok) { button.disabled = false; return toast(data.error || '验证码发送失败'); }
        let remaining = 60;
        button.textContent = `${remaining}s后重发`;
        countdownTimer = setInterval(() => { remaining -= 1; if (remaining <= 0) { clearInterval(countdownTimer); countdownTimer = null; button.disabled = false; button.textContent = '获取验证码'; } else button.textContent = `${remaining}s后重发`; }, 1000);
        toast('验证码已发送，请注意查收');
      } catch (error) { button.disabled = false; toast('网络错误，请重试'); }
    });
  };
  const setMode = next => { mode = next; tabs.forEach(tab => tab.classList.toggle('active', tab.dataset.tab === mode)); if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; } renderForm(); };
  tabs.forEach(tab => tab.addEventListener('click', () => setMode(tab.dataset.tab)));
  renderForm();
  form.addEventListener('submit', async event => {
    event.preventDefault();
    let body;
    let endpoint;
    if (mode === 'login') {
      const username = document.querySelector('#authUser').value.trim();
      const password = document.querySelector('#authPass').value;
      if (!username || !password) return toast('请输入用户名/手机号和密码');
      body = {username, password};
      endpoint = 'login';
    } else {
      const phone = document.querySelector('#authPhone').value.trim();
      const code = document.querySelector('#authCode').value.trim();
      const password = document.querySelector('#authPass').value;
      const confirm = document.querySelector('#authPassConfirm').value;
      if (!phone || !code || !password || !confirm) return toast('请完整填写注册信息');
      const passwordError = passwordValidationError(password);
      if (passwordError) return toast(passwordError);
      if (password !== confirm) return toast('两次输入的密码不一致');
      body = {phone, code, password};
      endpoint = 'register';
    }
    try {
      const response = await fetch(`/api/auth/${endpoint}`, {method:'POST', headers:{'Content-Type':'application/json'}, credentials:'same-origin', body:JSON.stringify(body)});
      const data = await response.json().catch(() => ({}));
      if (!response.ok) return toast(data.error || '操作失败');
      state.user = data.user; state.route = '/chat'; render();
    } catch (error) { toast('网络错误，请重试'); }
  });
}

async function renderResetPassword(){
  app.innerHTML = `<main class="auth-shell"><div class="auth-card"><div class="auth-brand">${logo}<span>星魔<small>STARDEVIL</small></span></div><h1>忘记密码</h1><p class="auth-hint">通过已绑定的手机号验证后，即可重置登录密码。</p><form id="resetForm" class="auth-form"><div class="field"><label>手机号</label><input id="resetPhone" inputmode="numeric" maxlength="11" placeholder="请输入已绑定的手机号" autocomplete="tel" required></div><div class="field"><label>短信验证码</label><div style="display:flex;gap:8px"><input id="resetCode" inputmode="numeric" maxlength="6" placeholder="请输入6位验证码" autocomplete="one-time-code" required style="min-width:0;flex:1"><button id="resetSendCode" class="button" type="button" style="white-space:nowrap;padding:0 13px">获取验证码</button></div></div><div class="field"><label>新密码</label><input id="resetPass" type="password" placeholder="至少8位，含大小写、数字和特殊字符" autocomplete="new-password" minlength="8" required></div><div class="field"><label>确认密码</label><input id="resetPassConfirm" type="password" placeholder="再次输入密码" autocomplete="new-password" minlength="8" required></div><button id="resetSubmit" class="button dark" type="submit" style="margin-top:6px">重置密码并登录</button></form><button class="inline-link" data-route="/login" style="display:block;margin:18px auto 0">返回登录</button><button class="button" data-route="/chat" style="width:100%;margin-top:14px">先体验访客聊天</button></div></main>`;
  bindRoutes();
  let countdownTimer = null;
  const sendButton = document.querySelector('#resetSendCode');
  sendButton.addEventListener('click', async () => {
    const phone = document.querySelector('#resetPhone').value.trim();
    if (!/^1[3-9]\d{9}$/.test(phone)) return toast('请输入有效的中国大陆手机号');
    sendButton.disabled = true;
    try {
      const response = await fetch('/api/auth/send-code', {method:'POST', headers:{'Content-Type':'application/json'}, credentials:'same-origin', body:JSON.stringify({phone, purpose:'reset'})});
      const data = await response.json().catch(() => ({}));
      if (!response.ok) { sendButton.disabled = false; return toast(data.error || '验证码发送失败'); }
      let remaining = 60;
      sendButton.textContent = `${remaining}s后重发`;
      countdownTimer = setInterval(() => { remaining -= 1; if (remaining <= 0) { clearInterval(countdownTimer); countdownTimer = null; sendButton.disabled = false; sendButton.textContent = '获取验证码'; } else sendButton.textContent = `${remaining}s后重发`; }, 1000);
      toast('验证码已发送，请注意查收');
    } catch (error) { sendButton.disabled = false; toast('网络错误，请重试'); }
  });
  document.querySelector('#resetForm').addEventListener('submit', async event => {
    event.preventDefault();
    const phone = document.querySelector('#resetPhone').value.trim();
    const code = document.querySelector('#resetCode').value.trim();
    const password = document.querySelector('#resetPass').value;
    const confirm = document.querySelector('#resetPassConfirm').value;
    if (!phone || !code || !password || !confirm) return toast('请完整填写重置密码信息');
    const passwordError = passwordValidationError(password);
    if (passwordError) return toast(passwordError);
    if (password !== confirm) return toast('两次输入的密码不一致');
    try {
      const response = await fetch('/api/auth/reset-password', {method:'POST', headers:{'Content-Type':'application/json'}, credentials:'same-origin', body:JSON.stringify({phone, code, password})});
      const data = await response.json().catch(() => ({}));
      if (!response.ok) return toast(data.error || '密码重置失败');
      state.user = data.user; state.route = '/chat'; render();
    } catch (error) { toast('网络错误，请重试'); }
  });
}

app.addEventListener('click',event=>{const modeButton=event.target.closest('[data-chat-mode]');if(modeButton){event.preventDefault();state.chatMode=modeButton.dataset.chatMode==='knowledge'?'knowledge':'smart';document.querySelectorAll('[data-chat-mode]').forEach(button=>{const active=button.dataset.chatMode===state.chatMode;button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));});const promptInput=document.querySelector('#prompt');if(promptInput){promptInput.placeholder=state.chatMode==='knowledge'?'请输入要查询的企业知识问题':'发消息给星魔';}return;}const copyMessageButton=event.target.closest('[data-action="copy-message"]');if(copyMessageButton){event.preventDefault();const answer=copyMessageButton.closest('.message')?.querySelector('.bubble')?.innerText?.trim()||'';if(!answer){toast('没有可复制的回答内容');return;}copyText(answer,'回答已复制').then(copied=>{if(!copied)return;copyMessageButton.classList.add('copied');copyMessageButton.title='已复制';copyMessageButton.setAttribute('aria-label','已复制');window.setTimeout(()=>{copyMessageButton.classList.remove('copied');copyMessageButton.title='复制回答';copyMessageButton.setAttribute('aria-label','复制回答');},1600);});return;}const speakButton=event.target.closest('[data-action="speak-message"]');if(speakButton){event.preventDefault();speakMessage(speakButton);return;}const copyButton=event.target.closest('[data-copy-value]');if(copyButton){event.preventDefault();copyText(copyButton.dataset.copyValue);return;}const logout=event.target.closest('[data-action="logout"]');if(logout){event.preventDefault();doLogout();return;}const sidebarToggle=event.target.closest('[data-action="toggle-sidebar"]');if(sidebarToggle){event.preventDefault();if(isMobile()){setSidebar(!document.querySelector('.chat-shell').classList.contains('sidebar-open'));}else{document.querySelector('.chat-shell').classList.toggle('sidebar-collapsed');}return;}const scrim=event.target.closest('[data-action="close-sidebar"]');if(scrim){event.preventDefault();closeSidebar();return;}const prompt=event.target.closest('[data-prompt]');if(prompt){const input=document.querySelector('#prompt');input.value=prompt.dataset.prompt;input.focus();document.querySelector('#send').disabled=false;}const open=event.target.closest('[data-open-chat]');if(open){state.conversationId=open.dataset.openChat;navigate('/chat');}});render();
