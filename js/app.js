import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.18.0/firebase-app.js';
import {
  getAuth, onAuthStateChanged, createUserWithEmailAndPassword,
  signInWithEmailAndPassword, signOut, updateProfile
} from 'https://www.gstatic.com/firebasejs/12.18.0/firebase-auth.js';
import {
  getFirestore, collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc,
  query, where, orderBy, serverTimestamp, writeBatch
} from 'https://www.gstatic.com/firebasejs/12.18.0/firebase-firestore.js';

const firebaseConfig = {
  apiKey: 'AIzaSyBKIPwKCZ1Wcx2OEHP2iB6FMWtugn9iRkU',
  authDomain: 'tournament-platform-b0d0f.firebaseapp.com',
  projectId: 'tournament-platform-b0d0f',
  storageBucket: 'tournament-platform-b0d0f.firebasestorage.app',
  messagingSenderId: '699622276448',
  appId: '1:699622276448:web:f63320ff47a5685c14f205',
  measurementId: 'G-6178HSY1YQ'
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const $ = id => document.getElementById(id);
const formatNames = { single: 'Single Elimination', groups: 'Group Stage + Knockout', double: 'Double Elimination' };

let currentUser = null;
let tournament = null;
let games = [];
let myPicks = {};
let myChampionPick = '';
let currentTournamentId = null;
let authMode = 'login';

function roundsFor(n) { return n === 12 ? 4 : Math.log2(n); }
function defaultPoints(rounds) { return Array.from({ length: rounds }, (_, i) => 2 ** i); }
function roundLabel(index, total, isTwelveTeam = false) {
  if (isTwelveTeam) return ['Opening Round', 'Quarterfinals', 'Semifinals', 'Final'][index] || `Round ${index + 1}`;
  const remaining = total - index;
  if (remaining === 1) return 'Final';
  if (remaining === 2) return 'Semifinals';
  if (remaining === 3) return 'Quarterfinals';
  return `Round of ${2 ** remaining}`;
}
function makeJoinCode() { return Math.random().toString(36).slice(2, 8).toUpperCase(); }
function getInviteCodeFromUrl() {
  try { return new URL(window.location.href).searchParams.get('join')?.trim().toUpperCase() || ''; }
  catch { return ''; }
}
function inviteLinkFor(t) {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('join', t.joinCode || '');
  return url.toString();
}
function rememberInvite(code) { if (code) localStorage.setItem('pendingTournamentInvite', code); }
function clearInviteFromUrl() {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('join')) return;
    url.searchParams.delete('join');
    window.history.replaceState({}, document.title, url.pathname + (url.search ? '?' + url.searchParams.toString() : '') + url.hash);
  } catch {}
}
function escapeHtml(value) { return String(value ?? '').replace(/[&<>'"]/g, ch => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', "'":'&#39;', '"':'&quot;' }[ch])); }
function setStatus(message, kind = 'info') { const el = $('status'); el.textContent = message; el.className = `status ${kind}`; }
function show(id, visible = true) { $(id).classList.toggle('hidden', !visible); }
function displayName() { return currentUser?.displayName || currentUser?.email?.split('@')[0] || 'Player'; }
function isAdmin() { return !!currentUser && tournament?.adminUid === currentUser.uid; }
function currentRound() { return Number(tournament?.currentRound ?? 0); }
function currentRoundGames() { return games.filter(g => Number(g.round) === currentRound()).sort((a,b) => a.gameNumber - b.gameNumber); }
function scoringForRound(r) { return Number(tournament?.scoring?.[`round-${r}`] ?? 0); }

function buildScoringInputs() {
  const format = $('format').value;
  const n = Number($('teamCount').value);
  const container = $('scoringInputs');
  container.innerHTML = '';
  if (format === 'groups') {
    const item = document.createElement('div');
    item.className = 'score-item';
    item.innerHTML = '<span>Group-stage match</span><input type="number" min="0" step="1" value="1" data-score-key="groupStage">';
    container.appendChild(item);
  }
  if (format === 'double') {
    const total = roundsFor(n);
    for (let i = 0; i < total; i++) {
      const item = document.createElement('div'); item.className='score-item';
      item.innerHTML = `<span>Winners Round ${i+1}</span><input type="number" min="0" step="1" value="${2 ** i}" data-score-key="wb-${i}">`;
      container.appendChild(item);
    }
    for (let i = 0; i < Math.max(1, 2*total-2); i++) {
      const item = document.createElement('div'); item.className='score-item';
      item.innerHTML = `<span>Losers Round ${i+1}</span><input type="number" min="0" step="1" value="${2 ** Math.min(i+1,total-1)}" data-score-key="lb-${i}">`;
      container.appendChild(item);
    }
    const gf = document.createElement('div'); gf.className='score-item';
    gf.innerHTML = '<span>Grand Final</span><input type="number" min="0" step="1" value="32" data-score-key="grandFinal">';
    container.appendChild(gf);
  } else {
    const knockoutTeams = format === 'groups' ? Number($('groupCount').value) * Number($('advancePerGroup').value) : n;
    const total = roundsFor(knockoutTeams);
    for (let i = 0; i < total; i++) {
      const item = document.createElement('div');
      item.className = 'score-item';
      item.innerHTML = `<span>${roundLabel(i, total, format === 'single' && n === 12)}</span><input type="number" min="0" step="1" value="${2 ** i}" data-score-key="round-${i}">`;
      container.appendChild(item);
    }
  }
  const champion = document.createElement('div');
  champion.className = 'score-item';
  champion.innerHTML = '<span>Overall Winner</span><input type="number" min="0" step="1" value="10" data-score-key="champion">';
  container.appendChild(champion);
}
function readScoring() {
  const result = {};
  document.querySelectorAll('[data-score-key]').forEach(input => result[input.dataset.scoreKey] = Math.max(0, Number(input.value) || 0));
  return result;
}
function showGroupSettings() { $('groupSettings').classList.toggle('hidden', $('format').value !== 'groups'); }

function updateAuthUI() {
  const loggedIn = !!currentUser;
  show('authCard', !loggedIn);
  show('userBar', loggedIn);
  show('createCard', loggedIn);
  show('myTournamentsCard', loggedIn);
  if (loggedIn) $('userEmail').textContent = displayName() + (currentUser.email ? ` · ${currentUser.email}` : '');
}
async function ensureUserProfile(user) {
  await setDoc(doc(db, 'users', user.uid), {
    displayName: user.displayName || user.email?.split('@')[0] || 'Player', updatedAt: serverTimestamp()
  }, { merge: true });
}
async function authenticate() {
  const email = $('authEmail').value.trim();
  const password = $('authPassword').value;
  const name = $('authName').value.trim();
  if (!email || password.length < 6) return setStatus('Enter a valid email and a password with at least 6 characters.', 'error');
  try {
    $('authBtn').disabled = true;
    if (authMode === 'signup') {
      const cred = await createUserWithEmailAndPassword(auth, email, password);
      if (name) await updateProfile(cred.user, { displayName: name });
      await ensureUserProfile(cred.user);
      setStatus('Account created.', 'success');
    } else {
      const cred = await signInWithEmailAndPassword(auth, email, password);
      await ensureUserProfile(cred.user);
      setStatus('Signed in.', 'success');
    }
    $('authPassword').value = '';
  } catch (err) { setStatus(err.message.replace('Firebase: ', ''), 'error'); }
  finally { $('authBtn').disabled = false; }
}
function setAuthMode(mode) {
  authMode = mode;
  $('authModeTitle').textContent = mode === 'signup' ? 'Create account' : 'Sign in';
  $('authBtn').textContent = mode === 'signup' ? 'Create account' : 'Sign in';
  $('authNameWrap').classList.toggle('hidden', mode !== 'signup');
  $('authToggle').textContent = mode === 'signup' ? 'Already have an account? Sign in' : 'Need an account? Create one';
}

function gameDocId(round, gameNumber) { return `r${round}-g${gameNumber}`; }
function createTwelveTeamGames(teams) {
  const records = [];
  const add = (round, gameNumber, teamA = null, teamB = null, fromGameA = null, fromGameB = null) => records.push({
    id: gameDocId(round, gameNumber), round, gameNumber, teamA, teamB, fromGameA, fromGameB,
    winner: null, status: round === 0 ? 'ready' : 'pending', stage: 'knockout'
  });
  // Seeds 5-12 play the opening round. Seeds 1-4 enter in the quarterfinals.
  [[teams[4],teams[11]],[teams[5],teams[10]],[teams[6],teams[9]],[teams[7],teams[8]]].forEach((pair,i)=>add(0,i,pair[0],pair[1]));
  // Quarterfinal placement preserves the 1-vs-8/9, 4-vs-5/12,
  // 2-vs-7/10, and 3-vs-6/11 seeded paths.
  [[teams[0],'r0-g3'],[teams[3],'r0-g0'],[teams[1],'r0-g2'],[teams[2],'r0-g1']].forEach((entry,i)=>add(1,i,entry[0],null,null,entry[1]));
  add(2,0,null,null,'r1-g0','r1-g1');
  add(2,1,null,null,'r1-g2','r1-g3');
  add(3,0,null,null,'r2-g0','r2-g1');
  return records;
}
function createGameRecords(teams) {
  if (teams.length === 12) return createTwelveTeamGames(teams);
  const total = roundsFor(teams.length);
  const records = [];
  for (let r = 0; r < total; r++) {
    const count = teams.length / 2 ** (r + 1);
    for (let m = 0; m < count; m++) {
      records.push({
        id: gameDocId(r, m), round: r, gameNumber: m,
        teamA: r === 0 ? teams[m * 2] : null,
        teamB: r === 0 ? teams[m * 2 + 1] : null,
        winner: null, status: r === 0 ? 'ready' : 'pending', stage: 'knockout'
      });
    }
  }
  return records;
}

async function createTournament() {
  if (!currentUser) return setStatus('Sign in first.', 'error');
  const name = $('name').value.trim() || 'My Tournament';
  const format = $('format').value;
  const teamCount = Number($('teamCount').value);
  const groups = Number($('groupCount').value);
  const advancePerGroup = Number($('advancePerGroup').value);
  const scoring = readScoring();
  
  if (teamCount === 12 && format !== 'single') return setStatus('The 12-team bye bracket is available for Single Elimination only.', 'error');
  if (format === 'groups') {
    if (teamCount % groups !== 0) return setStatus('The number of teams must divide evenly among the groups.', 'error');
    const knockoutTeams = groups * advancePerGroup;
    if (knockoutTeams < 2 || !Number.isInteger(Math.log2(knockoutTeams))) return setStatus('The number of teams advancing must create a power-of-two knockout field.', 'error');
  }
  const id = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const joinCode = makeJoinCode();
  const teams = Array.from({ length: teamCount }, (_, i) => `Team ${i + 1}`);
  let initialGames, stage;
  if (format === 'single') { initialGames = createGameRecords(teams); stage = 'knockout'; }
  else if (format === 'double') { initialGames = createDoubleGames(teams); initialGames.filter(g=>g.stage==='wb' && g.round===0).forEach(g=>g.status='ready'); stage='double'; }
  else { const built = createGroupGames(teams, groups); initialGames = built.records; stage = 'group'; }
  const data = {
    name, format, teamCount, groups: format === 'groups' ? groups : 0,
    advancePerGroup: format === 'groups' ? advancePerGroup : 0, teams, scoring, joinCode,
    adminUid: currentUser.uid, status: 'open', currentRound: 0, stage, champion: null,
    leaderboardPublished: false,
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  };
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'tournaments', id), data);
    batch.set(doc(db, 'tournaments', id, 'participants', currentUser.uid), {
      uid: currentUser.uid, displayName: displayName(), role: 'admin', points: 0, joinedAt: serverTimestamp()
    });
    batch.set(doc(db, 'users', currentUser.uid, 'tournaments', id), {
      tournamentId: id, name, role: 'admin', joinedAt: serverTimestamp()
    });
    initialGames.forEach(game => batch.set(doc(db, 'tournaments', id, 'games', game.id), game));
    await batch.commit();
    setStatus(`Tournament created. Join code: ${joinCode}`, 'success');
    await openTournament(id);
    await loadMyTournaments();
  } catch (err) { setStatus(err.message, 'error'); }
}

function roundRobin(teams) {
  const list = [...teams];
  if (list.length % 2) list.push(null);
  const rounds = list.length - 1, half = list.length / 2, gamesOut = [];
  for (let r = 0; r < rounds; r++) {
    for (let i = 0; i < half; i++) {
      const a = list[i], b = list[list.length - 1 - i];
      if (a && b) gamesOut.push({ a, b, matchday: r });
    }
    list.splice(1, 0, list.pop());
  }
  return gamesOut;
}
function createGroupGames(teams, groupCount) {
  const groups = Array.from({ length: groupCount }, () => []);
  teams.forEach((team, i) => groups[i % groupCount].push(team));
  const records = [];
  groups.forEach((group, gi) => {
    roundRobin(group).forEach((m, idx) => records.push({
      id: `group-${gi}-m-${idx}`, stage: 'group', group: gi, matchday: m.matchday, gameNumber: idx,
      teamA: m.a, teamB: m.b, winner: null, scoreA: null, scoreB: null, status: 'ready'
    }));
  });
  return { groups, records };
}
function createKnockoutGames(teams) { return createGameRecords(teams).map(g => ({ ...g, stage: 'knockout' })); }
function createDoubleGames(teams) {
  const n=teams.length, R=roundsFor(n), records=[];
  for(let r=0;r<R;r++){
    const count=n/2**(r+1);
    for(let m=0;m<count;m++) records.push({id:`wb-${r}-g-${m}`,stage:'wb',round:r,gameNumber:m,teamA:r===0?teams[m*2]:null,teamB:r===0?teams[m*2+1]:null,sourceA:r===0?null:`wb-${r-1}-g-${m*2}`,sourceB:r===0?null:`wb-${r-1}-g-${m*2+1}`,winner:null,status:r===0?'ready':'pending'});
  }
  let lbRound=0;
  let prevCount=n/4;
  if(prevCount>=1){
    for(let m=0;m<prevCount;m++) records.push({id:`lb-${lbRound}-g-${m}`,stage:'lb',round:lbRound,gameNumber:m,teamA:null,teamB:null,sourceA:`wb-0-g-${m*2}`,sourceAType:'loser',sourceB:`wb-0-g-${m*2+1}`,sourceBType:'loser',winner:null,status:'pending'});
    lbRound++;
  }
  for(let wbR=1;wbR<R;wbR++){
    const count=n/2**(wbR+1);
    for(let m=0;m<count;m++) records.push({id:`lb-${lbRound}-g-${m}`,stage:'lb',round:lbRound,gameNumber:m,teamA:null,teamB:null,sourceA:`lb-${lbRound-1}-g-${m}`,sourceAType:'winner',sourceB:`wb-${wbR}-g-${m}`,sourceBType:'loser',winner:null,status:'pending'});
    lbRound++;
    if(wbR<R-1){
      const minor=count/2;
      if(minor>=1){
        for(let m=0;m<minor;m++) records.push({id:`lb-${lbRound}-g-${m}`,stage:'lb',round:lbRound,gameNumber:m,teamA:null,teamB:null,sourceA:`lb-${lbRound-1}-g-${m*2}`,sourceAType:'winner',sourceB:`lb-${lbRound-1}-g-${m*2+1}`,sourceBType:'winner',winner:null,status:'pending'});
        lbRound++;
      }
    }
  }
  const lastLb=Math.max(0,lbRound-1);
  records.push({id:'gf-0',stage:'gf',round:0,gameNumber:0,teamA:null,teamB:null,sourceA:`wb-${R-1}-g-0`,sourceAType:'winner',sourceB:`lb-${lastLb}-g-0`,sourceBType:'winner',winner:null,status:'pending'});
  return records;
}
function sourceGame(id){ return games.find(g=>g.id===id); }
function resolveDoubleSources(game){
  const get=(source,type)=>{if(!source)return null;const g=sourceGame(source);if(!g)return null;return type==='loser'? (g.winner ? (g.teamA===g.winner?g.teamB:g.teamA) : null) : g.winner||null;};
  return {teamA:get(game.sourceA,game.sourceAType),teamB:get(game.sourceB,game.sourceBType)};
}
function refreshDoubleReadyGames(){
  games.filter(g=>['wb','lb','gf'].includes(g.stage)&&g.status==='pending').forEach(g=>{const r=resolveDoubleSources(g);if(r.teamA&&r.teamB){g.teamA=r.teamA;g.teamB=r.teamB;g.status='ready';}});
}
function doubleScoreFor(g){ if(g.stage==='wb') return Number(tournament.scoring?.[`wb-${g.round}`]??0); if(g.stage==='lb') return Number(tournament.scoring?.[`lb-${g.round}`]??0); return Number(tournament.scoring?.grandFinal??0); }

async function joinTournament(codeOverride = '') {
  if (!currentUser) {
    const code = (codeOverride || $('joinCode').value).trim().toUpperCase();
    if (code) rememberInvite(code);
    return setStatus('Sign in or create an account to join the tournament.', 'info');
  }
  const code = (codeOverride || $('joinCode').value).trim().toUpperCase();
  if (!code) return setStatus('Enter a tournament code.', 'error');
  try {
    const snap = await getDocs(query(collection(db, 'tournaments'), where('joinCode', '==', code)));
    if (snap.empty) return setStatus('No tournament found with that code.', 'error');
    const tdoc = snap.docs[0], t = tdoc.data(), uid = currentUser.uid;
    if (t.adminUid === uid) {
      localStorage.removeItem('pendingTournamentInvite');
      clearInviteFromUrl();
      setStatus(`This is your tournament: ${t.name}.`, 'success');
      await openTournament(tdoc.id);
      await loadMyTournaments();
      return;
    }
    const batch = writeBatch(db);
    batch.set(doc(db, 'tournaments', tdoc.id, 'participants', uid), {
      uid, displayName: displayName(), role: 'player', points: 0, joinedAt: serverTimestamp()
    }, { merge: true });
    batch.set(doc(db, 'users', uid, 'tournaments', tdoc.id), {
      tournamentId: tdoc.id, name: t.name, role: 'player', joinedAt: serverTimestamp()
    }, { merge: true });
    await batch.commit();
    localStorage.removeItem('pendingTournamentInvite');
    clearInviteFromUrl();
    setStatus(`Joined ${t.name}.`, 'success');
    await openTournament(tdoc.id);
    await loadMyTournaments();
  } catch (err) { setStatus(err.message, 'error'); }
}

async function processPendingInvite() {
  const urlCode = getInviteCodeFromUrl();
  if (urlCode) rememberInvite(urlCode);
  const code = urlCode || localStorage.getItem('pendingTournamentInvite') || '';
  if (!currentUser || !code) return;
  await joinTournament(code);
}


async function deleteTournament(tournamentId, name){
  if(!currentUser)return;
  const snap=await getDoc(doc(db,'tournaments',tournamentId));
  if(!snap.exists())return setStatus('Tournament already deleted.','info');
  if(snap.data().adminUid!==currentUser.uid)return setStatus('Only the tournament administrator can delete it.','error');
  if(!confirm(`Delete "${name||'this tournament'}" permanently? This removes the tournament, picks, results, and participants. This cannot be undone.`))return;
  try{
    const participants=await getDocs(collection(db,'tournaments',tournamentId,'participants'));
    const gamesSnap=await getDocs(collection(db,'tournaments',tournamentId,'games'));
    const picksSnap=await getDocs(collection(db,'tournaments',tournamentId,'picks'));
    const leaderboardSnap=await getDocs(collection(db,'tournaments',tournamentId,'leaderboard'));
    const refs=[...participants.docs.map(d=>d.ref),...gamesSnap.docs.map(d=>d.ref),...picksSnap.docs.map(d=>d.ref),...leaderboardSnap.docs.map(d=>d.ref),...participants.docs.map(d=>doc(db,'users',d.id,'tournaments',tournamentId))];
    refs.push(doc(db,'tournaments',tournamentId));
    for(let i=0;i<refs.length;i+=450){const batch=writeBatch(db);refs.slice(i,i+450).forEach(ref=>batch.delete(ref));await batch.commit();}
    if(currentTournamentId===tournamentId){tournament=null;games=[];currentTournamentId=null;show('tournament',false);}
    await loadMyTournaments(); setStatus('Tournament deleted.','success');
  }catch(err){setStatus(err.message,'error');}
}

async function loadMyTournaments() {
  if (!currentUser) return;
  const wrap = $('myTournaments');
  wrap.innerHTML = '<div class="muted">Loading tournaments…</div>';
  try {
    const snap = await getDocs(query(collection(db, 'users', currentUser.uid, 'tournaments'), orderBy('joinedAt', 'desc')));
    if (snap.empty) return void (wrap.innerHTML = '<div class="empty">No tournaments yet. Create one or join with a code.</div>');
    wrap.innerHTML = '';
    snap.docs.forEach(item => {
      const d = item.data(); const card = document.createElement('div');
      card.className = 'tournament-list-item';
      const open = document.createElement('button');
      open.className = 'tournament-open';
      open.innerHTML = `<strong>${escapeHtml(d.name || 'Tournament')}</strong><span>${escapeHtml(d.role || 'player')}</span>`;
      open.onclick = () => openTournament(d.tournamentId || item.id);
      card.appendChild(open);
      if ((d.role || '') === 'admin') {
        const del = document.createElement('button'); del.className='danger tournament-delete'; del.textContent='Delete';
        del.onclick = () => deleteTournament(d.tournamentId || item.id, d.name || 'Tournament');
        card.appendChild(del);
      }
      wrap.appendChild(card);
    });
  } catch (err) { wrap.innerHTML = `<div class="empty">Could not load tournaments: ${escapeHtml(err.message)}</div>`; }
}

async function loadGames(id) {
  const snap = await getDocs(collection(db, 'tournaments', id, 'games'));
  games = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a,b) => a.round - b.round || a.gameNumber - b.gameNumber);
}
async function openTournament(id) {
  try {
    const snap = await getDoc(doc(db, 'tournaments', id));
    if (!snap.exists()) throw new Error('Tournament not found.');
    tournament = { id: snap.id, ...snap.data() }; currentTournamentId = id;
    await loadGames(id);
    // Normalize older single-elimination game documents created before the
    // stage field was added, so Picks and Knockout Bracket can display them.
    if (tournament.format === 'single') {
      const missingStage = games.filter(g => !g.stage);
      if (missingStage.length && isAdmin()) {
        const batch = writeBatch(db);
        missingStage.forEach(g => { g.stage = 'knockout'; batch.update(doc(db, 'tournaments', id, 'games', g.id), { stage: 'knockout' }); });
        await batch.commit();
      } else {
        games.forEach(g => { if (!g.stage) g.stage = 'knockout'; });
      }
    }
    if (!tournament.stage) { tournament.stage = tournament.format === 'groups' ? 'group' : tournament.format === 'double' ? 'double' : 'knockout'; }
    // Migrate tournaments created by the earlier Firebase prototype.
    if (tournament.format === 'single' && games.length === 0 && isAdmin()) {
      const records = createGameRecords(tournament.teams || []);
      const batch = writeBatch(db);
      records.forEach(game => batch.set(doc(db, 'tournaments', id, 'games', game.id), game));
      batch.update(doc(db, 'tournaments', id), { status: 'open', currentRound: 0, champion: null, updatedAt: serverTimestamp() });
      await batch.commit();
      tournament.status = 'open'; tournament.currentRound = 0; tournament.champion = null; games = records;
    } else if (tournament.status === 'draft' && tournament.format === 'single') {
      tournament.status = 'open'; tournament.currentRound = Number(tournament.currentRound ?? 0);
    }
    const pickSnap = await getDoc(doc(db, 'tournaments', id, 'picks', currentUser.uid));
    const pickData = pickSnap.exists() ? pickSnap.data() : {};
    myPicks = pickData.picks || {}; myChampionPick = pickData.championPick || '';
    renderTournament();
  } catch (err) { setStatus(err.message, 'error'); }
}


async function loadParticipants() {
  const wrap = $('participantsList');
  if (!wrap || !currentTournamentId || !isAdmin()) return;
  wrap.innerHTML = '<div class="muted">Loading participants…</div>';
  try {
    const snap = await getDocs(collection(db, 'tournaments', currentTournamentId, 'participants'));
    const rows = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    rows.sort((a,b) => (a.role === 'admin' ? -1 : 1) || (a.displayName || '').localeCompare(b.displayName || ''));
    if (!rows.length) {
      wrap.innerHTML = '<div class="empty">No participants yet.</div>';
      return;
    }
    wrap.innerHTML = '';
    rows.forEach(p => {
      const row = document.createElement('div');
      row.className = 'participant-row';
      const info = document.createElement('div');
      info.innerHTML = `<strong>${escapeHtml(p.displayName || 'Player')}</strong><div class="muted small">${escapeHtml(p.id)}</div>`;
      const role = document.createElement('span');
      role.className = 'muted-pill';
      role.textContent = p.role === 'admin' ? 'Admin' : 'Player';
      row.append(info, role);
      if (p.role !== 'admin' && p.id !== currentUser.uid) {
        const remove = document.createElement('button');
        remove.className = 'danger';
        remove.textContent = 'Remove';
        remove.onclick = async () => {
          if (!confirm(`Remove ${p.displayName || 'this player'} from the tournament?`)) return;
          try {
            await deleteDoc(doc(db, 'tournaments', currentTournamentId, 'participants', p.id));
            setStatus('Participant removed.', 'success');
            await loadParticipants();
          } catch (err) { setStatus(err.message, 'error'); }
        };
        row.appendChild(remove);
      } else {
        row.appendChild(document.createElement('span'));
      }
      wrap.appendChild(row);
    });
  } catch (err) {
    wrap.innerHTML = `<div class="empty">Could not load participants: ${escapeHtml(err.message)}</div>`;
  }
}

function renderTeamEditor() {
  const wrap = $('teamEditor');
  if (!wrap || !tournament) return;
  const editable = isAdmin() && tournament.currentRound === 0 && tournament.status === 'open';
  wrap.innerHTML = '';
  (tournament.teams || []).forEach((team, i) => {
    const row = document.createElement('label');
    row.className = 'team-row';
    row.innerHTML = `<span>${i + 1}</span><input data-team-index="${i}" value="${escapeHtml(team)}" ${editable ? '' : 'disabled'}>`;
    wrap.appendChild(row);
  });
  $('saveTeamsBtn').disabled = !editable;
  $('settingsLockNote').textContent = editable
    ? 'Team names can be changed until picks have been made.'
    : 'Team names are locked after the tournament advances or picks are no longer open.';
}

function renderAdminPanel() {
  const panel = $('adminPanel');
  if (!panel) return;
  if (!isAdmin()) { panel.classList.add('hidden'); return; }
  panel.classList.remove('hidden');
  $('adminTournamentName').value = tournament.name || '';
  $('adminJoinCode').textContent = tournament.joinCode || '';
  renderInviteLink();
  $('adminStageNote').textContent = tournament.status === 'complete' ? 'Complete' : tournament.stage === 'group' ? `Group Matchday ${currentRound() + 1}` : tournament.format === 'double' ? 'Double Elimination' : `Round ${currentRound() + 1}`;
  renderTeamEditor();
  loadParticipants();
}

async function saveTournamentSettings() {
  if (!isAdmin()) return;
  const name = $('adminTournamentName').value.trim() || 'My Tournament';
  try {
    await updateDoc(doc(db, 'tournaments', currentTournamentId), { name, updatedAt: serverTimestamp() });
    tournament.name = name;
    $('tournamentTitle').textContent = name;
    await loadMyTournaments();
    setStatus('Tournament settings saved.', 'success');
  } catch (err) { setStatus(err.message, 'error'); }
}

async function saveTeamNames() {
  if (!isAdmin() || tournament.currentRound !== 0 || tournament.status !== 'open') return;
  const inputs=[...document.querySelectorAll('[data-team-index]')];
  const names=inputs.map((input,i)=>input.value.trim()||`Team ${i+1}`);
  if(new Set(names.map(n=>n.toLowerCase())).size!==names.length)return setStatus('Team names must be unique.','error');
  try{
    const ps=await getDocs(collection(db,'tournaments',currentTournamentId,'picks'));
    if(ps.docs.some(d=>Object.keys(d.data().picks||{}).length>0||d.data().championPick))return setStatus('Team names cannot be changed after picks have been made. Reset the test tournament or create a new one.','error');
    const batch=writeBatch(db);
    batch.update(doc(db,'tournaments',currentTournamentId),{teams:names,updatedAt:serverTimestamp()});
    if(tournament.stage==='knockout'){
      if (Number(tournament.teamCount) === 12) {
        const rebuilt = createTwelveTeamGames(names);
        games.forEach(g => batch.delete(doc(db,'tournaments',currentTournamentId,'games',g.id)));
        rebuilt.forEach(g => batch.set(doc(db,'tournaments',currentTournamentId,'games',g.id),g));
        games = rebuilt;
      } else {
        games.filter(g=>g.stage==='knockout'&&g.round===0).forEach((g,i)=>{g.teamA=names[i*2];g.teamB=names[i*2+1];batch.update(doc(db,'tournaments',currentTournamentId,'games',g.id),{teamA:g.teamA,teamB:g.teamB})});
      }
    }else if(tournament.stage==='group'){
      const rebuilt=createGroupGames(names,Number(tournament.groups)).records;
      games.filter(g=>g.stage==='group').forEach(g=>batch.delete(doc(db,'tournaments',currentTournamentId,'games',g.id)));
      rebuilt.forEach(g=>batch.set(doc(db,'tournaments',currentTournamentId,'games',g.id),g));
      games=rebuilt;
    }
    await batch.commit(); tournament.teams=names; setStatus('Team names saved.','success'); renderTournament();
  }catch(err){setStatus(err.message,'error')}
}

async function copyJoinCode() {
  if (!tournament?.joinCode) return;
  try {
    await navigator.clipboard.writeText(tournament.joinCode);
    setStatus('Join code copied to clipboard.', 'success');
  } catch {
    setStatus(`Join code: ${tournament.joinCode}`, 'info');
  }
}

function renderInviteLink() {
  const input = $('inviteLink');
  if (input && tournament?.joinCode) input.value = inviteLinkFor(tournament);
}

async function copyInviteLink() {
  if (!tournament?.joinCode) return;
  const link = inviteLinkFor(tournament);
  try {
    await navigator.clipboard.writeText(link);
    setStatus('Invite link copied. Send it to anyone you want to invite.', 'success');
  } catch {
    const input = $('inviteLink');
    input?.select();
    setStatus('Invite link is shown above. Copy it and send it to your players.', 'info');
  }
}

async function shareInviteLink() {
  if (!tournament?.joinCode) return;
  const link = inviteLinkFor(tournament);
  if (navigator.share) {
    try {
      await navigator.share({ title: tournament.name || 'Tournament invitation', text: `Join ${tournament.name || 'my tournament'} on Tournament Platform`, url: link });
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return;
    }
  }
  await copyInviteLink();
}

function updateFormatTabs() {
  const showGroups = tournament?.format === 'groups';
  const showDouble = tournament?.format === 'double';
  const groupsTab = document.querySelector('.tab[data-tab="groups"]');
  const doubleTab = document.querySelector('.tab[data-tab="double"]');
  if (groupsTab) groupsTab.classList.toggle('hidden', !showGroups);
  if (doubleTab) doubleTab.classList.toggle('hidden', !showDouble);

  // If the user was viewing a format-specific tab and then opens a tournament
  // where that tab does not apply, return them to Picks automatically.
  const activeTab = document.querySelector('.tab.active');
  if (activeTab && activeTab.classList.contains('hidden')) {
    document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
    const picksTab = document.querySelector('.tab[data-tab="picks"]');
    picksTab?.classList.add('active');
    $('picks')?.classList.add('active');
  }
}

function renderTournament() {
  if (!tournament) return;
  show('tournament', true);
  $('tournamentTitle').textContent = tournament.name;
  $('formatBadge').textContent = `${formatNames[tournament.format]} · Code ${tournament.joinCode}`;
  $('statusBadge').textContent = tournament.status === 'complete' ? 'Complete' : tournament.format === 'double' ? `Double Elimination · ${tournament.status === 'locked' ? 'locked' : 'open'}` : tournament.stage === 'group' ? `Group Matchday ${currentRound() + 1} ${tournament.status === 'locked' ? 'locked' : 'open'}` : `Round ${currentRound() + 1} ${tournament.status === 'locked' ? 'locked' : 'open'}`;
  show('adminControls', isAdmin());
  updateFormatTabs();
  renderAdminPanel();
  $('lockBtn').textContent = tournament.status === 'open' ? 'Lock picks' : tournament.status === 'locked' ? 'Unlock picks' : 'Tournament complete';
  $('lockBtn').disabled = tournament.status === 'complete';
  renderPicks(); renderBracket(); renderGroups(); renderDouble(); renderLeaderboard();
}

async function saveMyPicks() {
  if (!currentUser || !currentTournamentId) return;
  await setDoc(doc(db, 'tournaments', currentTournamentId, 'picks', currentUser.uid), {
    uid: currentUser.uid, picks: myPicks, championPick: myChampionPick, updatedAt: serverTimestamp()
  }, { merge: true });
}

function renderPicks() {
  const wrap = $('games'); wrap.innerHTML = '';
  if (tournament.format === 'single') return renderKnockoutPicks(wrap);
  if (tournament.format === 'groups') return renderGroupPicks(wrap);
  if (tournament.format === 'double') return renderDoublePicks(wrap);
  renderChampionPick();
}
function renderChampionPick() {
  const champion = $('championPick');
  champion.innerHTML = '<option value="">Select a team</option>' + tournament.teams.map(t => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');
  champion.value = myChampionPick || '';
  champion.disabled = tournament.status !== 'open';
  $('championPoints').textContent = `${tournament.scoring?.champion ?? 0} points`;
  champion.onchange = async () => { myChampionPick = champion.value; try { await saveMyPicks(); setStatus('Overall winner pick saved.', 'success'); } catch (err) { setStatus(err.message, 'error'); } };
}
function renderKnockoutPicks(wrap) {
  const round = currentRound(), rg = games.filter(g => g.stage === 'knockout' && Number(g.round) === round).sort((a,b)=>a.gameNumber-b.gameNumber), locked = tournament.status !== 'open';
  const title = document.createElement('h4'); title.className='round-title'; title.textContent=roundLabel(round, roundsFor(tournament.teamCount), Number(tournament.teamCount) === 12); wrap.appendChild(title);
  const intro=document.createElement('p'); intro.className='muted'; intro.textContent=round===0?'Make your picks for the opening round.':'These matchups were created from official winners.'; wrap.appendChild(intro);
  rg.forEach(game => {
    const card=document.createElement('div'); card.className='game-card'; const key=game.id, selected=myPicks[key]||'', a=game.teamA||'TBD', b=game.teamB||'TBD';
    card.innerHTML=`<div class="game-meta">Game ${game.gameNumber+1} · ${scoringForRound(round)} points${locked?' · Picks locked':''}</div>`;
    const left=document.createElement('button'); left.textContent=a; left.className=selected==='A'?'selected':''; left.disabled=locked||a==='TBD';
    const right=document.createElement('button'); right.textContent=b; right.className=selected==='B'?'selected':''; right.disabled=locked||b==='TBD';
    const vs=document.createElement('div'); vs.className='vs'; vs.textContent='VS';
    left.onclick=()=>choosePick(key,'A'); right.onclick=()=>choosePick(key,'B'); card.append(left,vs,right); wrap.appendChild(card);
  });
  renderAdminResults(); renderChampionPick();
}
function renderGroupPicks(wrap) {
  const md=currentRound(), rg=games.filter(g=>g.stage==='group'&&Number(g.matchday)===md).sort((a,b)=>a.group-b.group||a.gameNumber-b.gameNumber), locked=tournament.status!=='open';
  const title=document.createElement('h4'); title.className='round-title'; title.textContent=`Group Matchday ${md+1}`; wrap.appendChild(title);
  const intro=document.createElement('p'); intro.className='muted'; intro.textContent='Pick Team A, Draw, or Team B for each group match.'; wrap.appendChild(intro);
  rg.forEach(g=>{
    const card=document.createElement('div'); card.className='game-card three-choice'; const selected=myPicks[g.id]||'';
    card.innerHTML=`<div class="game-meta">Group ${g.group+1} · ${escapeHtml(g.teamA)} vs ${escapeHtml(g.teamB)} · ${Number(tournament.scoring?.groupStage??0)} points${locked?' · Picks locked':''}</div>`;
    [['A',g.teamA],['D','Draw'],['B',g.teamB]].forEach(([value,label])=>{const b=document.createElement('button');b.textContent=label;b.className=selected===value?'selected':'';b.disabled=locked;b.onclick=()=>choosePick(g.id,value);card.appendChild(b)});
    wrap.appendChild(card);
  });
  renderGroupAdminResults(); renderChampionPick();
}
async function choosePick(key, value) {
  if (tournament.status !== 'open') return;
  myPicks[key] = value;
  try { await saveMyPicks(); renderPicks(); setStatus('Pick saved.', 'success'); }
  catch (err) { setStatus(err.message, 'error'); }
}

function renderAdminResults() {
  const wrap = $('adminResults');
  if (!isAdmin() || tournament.status !== 'locked') return void (wrap.innerHTML = '');
  const round = currentRound(), rg = currentRoundGames();
  wrap.innerHTML = `<div class="admin-results-head"><div><h3>Enter official results</h3><p class="muted">Choose the official winner of every game. This awards points and creates the next round.</p></div></div>`;
  rg.forEach(game => {
    const card = document.createElement('div'); card.className = 'result-card';
    const winner = game.winner || '';
    const a = game.teamA || 'TBD', b = game.teamB || 'TBD';
    card.innerHTML = `<div><strong>Game ${game.gameNumber + 1}</strong><span class="muted">${scoringForRound(round)} points</span></div>`;
    const controls = document.createElement('div'); controls.className = 'result-buttons';
    [a,b].forEach(team => {
      const btn = document.createElement('button'); btn.textContent = team; btn.disabled = team === 'TBD'; btn.className = winner === team ? 'selected' : 'secondary';
      btn.onclick = () => { game.winner = team; controls.querySelectorAll('button').forEach(x => x.classList.remove('selected')); btn.classList.add('selected'); };
      controls.appendChild(btn);
    });
    card.appendChild(controls); wrap.appendChild(card);
  });
  const save = document.createElement('button'); save.className = 'primary'; save.textContent = round === roundsFor(tournament.teamCount) - 1 ? 'Save Final Result' : 'Save Results & Open Next Round'; save.onclick = saveRoundResults;
  wrap.appendChild(save);
}

async function saveRoundResults() {
  if (!isAdmin() || tournament.status !== 'locked') return;
  const rg = currentRoundGames();
  if (rg.some(g => !g.winner)) return setStatus('Select an official winner for every game before continuing.', 'error');
  const round = currentRound(), total = roundsFor(tournament.teamCount), batch = writeBatch(db);
  rg.forEach(game => batch.update(doc(db, 'tournaments', currentTournamentId, 'games', game.id), { winner: game.winner, status: 'complete', completedAt: serverTimestamp() }));
  if (round === total - 1) {
    batch.update(doc(db, 'tournaments', currentTournamentId), { status: 'complete', champion: rg[0].winner, updatedAt: serverTimestamp() });
  } else {
    const nextGames = games.filter(g => Number(g.round) === round + 1);
    nextGames.forEach((ng, i) => {
      const winnerFrom = sourceId => rg.find(g => g.id === sourceId)?.winner || null;
      const left = ng.fromGameA ? winnerFrom(ng.fromGameA) : (ng.teamA || rg[i * 2]?.winner || null);
      const right = ng.fromGameB ? winnerFrom(ng.fromGameB) : (ng.teamB || rg[i * 2 + 1]?.winner || null);
      batch.update(doc(db, 'tournaments', currentTournamentId, 'games', ng.id), { teamA: left, teamB: right, status: 'ready', winner: null });
      ng.teamA = left; ng.teamB = right; ng.status = 'ready'; ng.winner = null;
    });
    batch.update(doc(db, 'tournaments', currentTournamentId), { status: 'open', currentRound: round + 1, updatedAt: serverTimestamp() });
  }
  try {
    await batch.commit();
    await recalculateScores();
    await openTournament(currentTournamentId);
    setStatus(round === total - 1 ? 'Final result saved. Tournament complete!' : 'Results saved. The next round is now open.', 'success');
  } catch (err) { setStatus(err.message, 'error'); }
}

function calculateStandings(groupGames){
  const groupCount=Number(tournament.groups), maps=Array.from({length:groupCount},()=>new Map());
  const groups=Array.from({length:groupCount},()=>[]); (tournament.teams||[]).forEach((team,i)=>groups[i%groupCount].push(team));
  groups.forEach((g,gi)=>g.forEach(team=>maps[gi].set(team,{team,played:0,wins:0,draws:0,losses:0,gf:0,ga:0,gd:0,points:0})));
  groupGames.forEach(g=>{if(g.scoreA==null||g.scoreB==null)return;const A=g.teamA,B=g.teamB;if(!A||!B)return;const a=maps[g.group].get(A),b=maps[g.group].get(B);if(!a||!b)return;a.played++;b.played++;a.gf+=Number(g.scoreA);a.ga+=Number(g.scoreB);b.gf+=Number(g.scoreB);b.ga+=Number(g.scoreA);a.gd=a.gf-a.ga;b.gd=b.gf-b.ga;if(g.scoreA>g.scoreB){a.wins++;a.points+=3;b.losses++}else if(g.scoreB>g.scoreA){b.wins++;b.points+=3;a.losses++}else{a.draws++;b.draws++;a.points++;b.points++}});
  return maps.map((m,i)=>({group:i,rows:[...m.values()].sort((a,b)=>b.points-a.points||b.gd-a.gd||b.gf-a.gf||b.wins-a.wins||a.team.localeCompare(b.team))}));
}
function renderBracket(){
  const wrap=$('bracketView');wrap.innerHTML='';
  if(tournament.format==='groups'&&tournament.stage==='group')return void(wrap.innerHTML='<div class="empty">The knockout bracket will appear after the group stage is complete.</div>');
  if(tournament.format==='double')return void(wrap.innerHTML='<div class="empty">Use the Double Elimination tab to view the live winners and losers brackets.</div>');
  const field=tournament.format==='groups'?Number(tournament.groups)*Number(tournament.advancePerGroup):Number(tournament.teamCount),total=roundsFor(field),grid=document.createElement('div');grid.className='bracket-grid';
  for(let r=0;r<total;r++){const col=document.createElement('div');col.className='bracket-round';const h=document.createElement('h4');h.textContent=roundLabel(r,total,tournament.format==='single'&&Number(tournament.teamCount)===12);col.appendChild(h);games.filter(g=>g.stage==='knockout'&&g.round===r).forEach(game=>{const box=document.createElement('div');box.className='bracket-match';const a=game.teamA||'TBD',b=game.teamB||'TBD';box.innerHTML=`<div class="${game.winner===a?'winner':''}">${escapeHtml(a)}</div><div class="${game.winner===b?'winner':''}">${escapeHtml(b)}</div><small class="muted">${game.winner?`Winner: ${escapeHtml(game.winner)}`:'Not played'}</small>`;col.appendChild(box)});grid.appendChild(col)}wrap.appendChild(grid);
}
function renderGroups(){
  const wrap=$('groupsView');if(tournament.format!=='groups')return void(wrap.innerHTML='<div class="empty">Group stage is not enabled for this tournament.</div>');
  const standings=calculateStandings(games.filter(g=>g.stage==='group'));wrap.innerHTML='';
  standings.forEach(g=>{const card=document.createElement('div');card.className='group-card';card.innerHTML=`<h4>Group ${g.group+1}</h4><table><thead><tr><th>Team</th><th>W</th><th>D</th><th>L</th><th>GD</th><th>Pts</th></tr></thead><tbody>${g.rows.map((r,i)=>`<tr><td><strong>${i<Number(tournament.advancePerGroup)?'→ ':''}${escapeHtml(r.team)}</strong></td><td>${r.wins}</td><td>${r.draws}</td><td>${r.losses}</td><td>${r.gd}</td><td><strong>${r.points}</strong></td></tr>`).join('')}</tbody></table>`;wrap.appendChild(card)});
}
function renderDoublePicks(wrap){
  refreshDoubleReadyGames();
  const ready=games.filter(g=>['wb','lb','gf'].includes(g.stage)&&g.status==='ready').sort((a,b)=>a.stage.localeCompare(b.stage)||a.round-b.round||a.gameNumber-b.gameNumber);
  const intro=document.createElement('p');intro.className='muted';intro.textContent='Pick the winner of every currently available matchup. Winners and losers feed the correct bracket automatically.';wrap.appendChild(intro);
  if(!ready.length && tournament.status!=='complete'){const e=document.createElement('div');e.className='empty';e.textContent='No matchups are ready yet. The administrator must enter the official results.';wrap.appendChild(e);}
  ready.forEach(game=>{const card=document.createElement('div');card.className='game-card two-choice';const selected=myPicks[game.id]||'',a=game.teamA||'TBD',b=game.teamB||'TBD';card.innerHTML=`<div class="game-meta">${game.stage==='wb'?'Winners':game.stage==='lb'?'Losers':'Grand Final'} · Round ${game.round+1} · ${doubleScoreFor(game)} points${tournament.status!=='open'?' · Picks locked':''}</div>`;[['A',a],['B',b]].forEach(([v,label])=>{const btn=document.createElement('button');btn.textContent=label;btn.className=selected===v?'selected':'';btn.disabled=tournament.status!=='open';btn.onclick=()=>choosePick(game.id,v);card.appendChild(btn)});wrap.appendChild(card)});
  renderDoubleAdminResults(); renderChampionPick();
}
async function saveDoubleResults(){
  if(!isAdmin()||tournament.status!=='locked')return;
  refreshDoubleReadyGames(); const rg=games.filter(g=>['wb','lb','gf'].includes(g.stage)&&g.status==='ready'); if(rg.some(g=>!g.winner))return setStatus('Select an official winner for every ready double-elimination game.','error');
  const batch=writeBatch(db);
  rg.forEach(g=>{g.status='complete'; batch.update(doc(db,'tournaments',currentTournamentId,'games',g.id),{winner:g.winner,status:'complete',completedAt:serverTimestamp()});});
  // Resolve every newly available matchup, including both winners- and losers-bracket feeds.
  games.filter(g=>['wb','lb','gf'].includes(g.stage)&&g.status==='pending').forEach(g=>{
    const r=resolveDoubleSources(g);
    if(r.teamA&&r.teamB){g.teamA=r.teamA;g.teamB=r.teamB;g.status='ready';batch.update(doc(db,'tournaments',currentTournamentId,'games',g.id),{teamA:r.teamA,teamB:r.teamB,status:'ready'});}
  });
  const gf0=games.find(g=>g.id==='gf-0'), gf1=games.find(g=>g.id==='gf-1');
  if(gf1 && gf1.status==='complete' && gf1.winner){
    batch.update(doc(db,'tournaments',currentTournamentId),{status:'complete',champion:gf1.winner,updatedAt:serverTimestamp()});
  } else if(gf0 && gf0.status==='complete' && gf0.winner){
    const wbChamp=gf0.teamA, lbChamp=gf0.teamB;
    if(gf0.winner===wbChamp){
      batch.update(doc(db,'tournaments',currentTournamentId),{status:'complete',champion:gf0.winner,updatedAt:serverTimestamp()});
    } else if(!gf1){
      const reset={id:'gf-1',stage:'gf',round:1,gameNumber:1,teamA:wbChamp,teamB:lbChamp,winner:null,status:'ready',sourceA:'gf-0',sourceAType:'winner',sourceB:'gf-0',sourceBType:'winner'};
      batch.set(doc(db,'tournaments',currentTournamentId,'games','gf-1'),reset); games.push(reset); batch.update(doc(db,'tournaments',currentTournamentId),{status:'open',updatedAt:serverTimestamp()});
    }
  } else {
    batch.update(doc(db,'tournaments',currentTournamentId),{status:'open',updatedAt:serverTimestamp()});
  }
  try{await batch.commit();await recalculateScores();await openTournament(currentTournamentId);setStatus(tournament.status==='complete'?'Tournament complete!':'Results saved. The next double-elimination matchups are ready.','success')}catch(e){setStatus(e.message,'error')}
}
function renderDoubleAdminResults(){
  const wrap=$('adminResults'); if(!isAdmin()||tournament.status!=='locked'||tournament.format!=='double')return void(wrap.innerHTML='');
  refreshDoubleReadyGames(); const rg=games.filter(g=>['wb','lb','gf'].includes(g.stage)&&g.status==='ready');wrap.innerHTML='<div class="admin-results-head"><h3>Enter official results</h3><p class="muted">Complete every ready matchup. A winners-bracket loss feeds the losers bracket automatically.</p></div>';
  rg.forEach(g=>{const card=document.createElement('div');card.className='result-card';card.innerHTML=`<div><strong>${g.stage==='wb'?'Winners':g.stage==='lb'?'Losers':'Grand Final'} Round ${g.round+1}, Game ${g.gameNumber+1}</strong><span class="muted">${doubleScoreFor(g)} points</span></div>`;const controls=document.createElement('div');controls.className='result-buttons';[g.teamA,g.teamB].forEach(team=>{const btn=document.createElement('button');btn.textContent=team;btn.className=g.winner===team?'selected':'secondary';btn.onclick=()=>{g.winner=team;controls.querySelectorAll('button').forEach(x=>x.classList.remove('selected'));btn.classList.add('selected')};controls.appendChild(btn)});card.appendChild(controls);wrap.appendChild(card)});const save=document.createElement('button');save.className='primary';save.textContent='Save Results & Continue';save.onclick=saveDoubleResults;wrap.appendChild(save);
}
function renderDouble(){
  const wrap=$('doubleView'); wrap.innerHTML='';
  if(tournament.format!=='double') return void(wrap.innerHTML='<div class="empty">Double elimination is not enabled for this tournament.</div>');
  refreshDoubleReadyGames();
  const sections=[['wb','Winners Bracket'],['lb','Losers Bracket'],['gf','Grand Final']];
  sections.forEach(([stage,title])=>{
    const list=games.filter(g=>g.stage===stage).sort((a,b)=>a.round-b.round||a.gameNumber-b.gameNumber); if(!list.length)return;
    const h=document.createElement('h3');h.textContent=title;wrap.appendChild(h);
    const grid=document.createElement('div');grid.className='bracket-grid';
    [...new Set(list.map(g=>g.round))].forEach(r=>{const col=document.createElement('div');col.className='bracket-round';const hh=document.createElement('h4');hh.textContent=stage==='gf'?'Grand Final':`${title} ${r+1}`;col.appendChild(hh);list.filter(g=>g.round===r).forEach(g=>{const box=document.createElement('div');box.className='bracket-match';const a=g.teamA||'TBD',b=g.teamB||'TBD';box.innerHTML=`<div class="${g.winner===a?'winner':''}">${escapeHtml(a)}</div><div class="${g.winner===b?'winner':''}">${escapeHtml(b)}</div><small class="muted">${g.winner?`Winner: ${escapeHtml(g.winner)}`:g.status==='ready'?'Ready':'Waiting'}</small>`;col.appendChild(box)});grid.appendChild(col)});wrap.appendChild(grid);
  });
  if(tournament.status==='complete') {const c=document.createElement('div');c.className='empty';c.innerHTML=`<strong>Champion:</strong> ${escapeHtml(tournament.champion||'Unknown')}`;wrap.appendChild(c);}
}
function renderGroupAdminResults(){
  const wrap=$('groupAdminResults');if(!wrap)return;if(!isAdmin()||tournament.status!=='locked'||tournament.stage!=='group')return void(wrap.innerHTML='');
  const md=currentRound(),rg=games.filter(g=>g.stage==='group'&&g.matchday===md);wrap.innerHTML='<div class="admin-results-head"><h3>Enter group results</h3><p class="muted">Enter the final score. A draw is allowed. Standings use 3 points for a win, 1 for a draw, 0 for a loss.</p></div>';
  rg.forEach(g=>{const card=document.createElement('div');card.className='result-card';card.innerHTML=`<div><strong>Group ${g.group+1}: ${escapeHtml(g.teamA)} vs ${escapeHtml(g.teamB)}</strong><span class="muted">Group match · ${Number(tournament.scoring?.groupStage??0)} points</span></div>`;const controls=document.createElement('div');controls.className='result-buttons';const a=document.createElement('input');a.type='number';a.min='0';a.step='1';a.placeholder='A score';a.value=g.scoreA??'';const b=document.createElement('input');b.type='number';b.min='0';b.step='1';b.placeholder='B score';b.value=g.scoreB??'';a.oninput=()=>g.scoreA=a.value===''?null:Number(a.value);b.oninput=()=>g.scoreB=b.value===''?null:Number(b.value);controls.append(a,b);card.appendChild(controls);wrap.appendChild(card)});
  const save=document.createElement('button');save.className='primary';const max=Math.max(...games.filter(g=>g.stage==='group').map(g=>Number(g.matchday)));save.textContent=md===max?'Finish Group Stage & Create Knockout':'Save Results & Open Next Matchday';save.onclick=saveGroupResults;wrap.appendChild(save);
}
async function saveGroupResults(){
  if(!isAdmin()||tournament.status!=='locked'||tournament.stage!=='group')return;const all=games.filter(g=>g.stage==='group'),md=currentRound(),rg=all.filter(g=>g.matchday===md);if(rg.some(g=>g.scoreA==null||g.scoreB==null||g.scoreA<0||g.scoreB<0))return setStatus('Enter both final scores for every group match.','error');
  const batch=writeBatch(db);rg.forEach(g=>{g.winner=g.scoreA>g.scoreB?'A':g.scoreB>g.scoreA?'B':'D';batch.update(doc(db,'tournaments',currentTournamentId,'games',g.id),{scoreA:g.scoreA,scoreB:g.scoreB,winner:g.winner,status:'complete',completedAt:serverTimestamp()})});
  try{const max=Math.max(...all.map(g=>Number(g.matchday)));if(md<max){batch.update(doc(db,'tournaments',currentTournamentId),{status:'open',currentRound:md+1,updatedAt:serverTimestamp()});await batch.commit();await openTournament(currentTournamentId);await recalculateScores();setStatus(`Results saved. Group Matchday ${md+2} is now open.`,'success');}else{const standings=calculateStandings(all),qualifiers=[];standings.forEach(g=>g.rows.slice(0,Number(tournament.advancePerGroup)).forEach(r=>qualifiers.push(r.team)));const ko=createKnockoutGames(qualifiers);ko.forEach(g=>batch.set(doc(db,'tournaments',currentTournamentId,'games',g.id),g));batch.update(doc(db,'tournaments',currentTournamentId),{status:'open',stage:'knockout',currentRound:0,champion:null,standings,updatedAt:serverTimestamp()});await batch.commit();await openTournament(currentTournamentId);await recalculateScores();setStatus('Group stage complete. The knockout bracket is now open.','success')}}catch(e){setStatus(e.message,'error')}
}
async function renderLeaderboard(){
  const wrap = $('leaderboardView');
  wrap.innerHTML = '<div class="muted">Loading leaderboard…</div>';
  if (!currentTournamentId) return;
  try {
    // Refresh the publication flag so participants see newly published results.
    const tournamentSnap = await getDoc(doc(db, 'tournaments', currentTournamentId));
    if (!tournamentSnap.exists()) throw new Error('Tournament not found.');
    tournament.leaderboardPublished = tournamentSnap.data().leaderboardPublished === true;
    if (!tournament.leaderboardPublished) {
      wrap.innerHTML = '<div class="empty">The leaderboard will appear after the administrator enters the first official results.</div>';
      return;
    }
    const snap = await getDocs(collection(db, 'tournaments', currentTournamentId, 'leaderboard'));
    const rows = snap.docs.map(d => ({
      name: d.data().displayName || 'Player',
      points: Number(d.data().points || 0),
      role: d.data().role
    })).sort((a,b) => b.points-a.points || a.name.localeCompare(b.name));
    wrap.innerHTML = rows.length
      ? rows.map((r,i) => `<div class="leader-row"><strong>${i+1}</strong><span>${escapeHtml(r.name)}${r.role==='admin'?' · Admin':''}</span><strong>${r.points}</strong></div>`).join('')
      : '<div class="empty">No participants yet.</div>';
  } catch (e) {
    wrap.innerHTML = `<div class="empty">Could not load leaderboard: ${escapeHtml(e.message)}</div>`;
  }
}

async function recalculateScores() {
  if (!isAdmin() || !currentTournamentId) return;

  // Always read the latest saved tournament and game documents. The in-memory
  // `games` array can still contain pre-result statuses immediately after a save.
  const tournamentRef = doc(db, 'tournaments', currentTournamentId);
  const [tournamentSnap, participantSnap, pickSnap, gameSnap] = await Promise.all([
    getDoc(tournamentRef),
    getDocs(collection(db, 'tournaments', currentTournamentId, 'participants')),
    getDocs(collection(db, 'tournaments', currentTournamentId, 'picks')),
    getDocs(collection(db, 'tournaments', currentTournamentId, 'games'))
  ]);
  if (!tournamentSnap.exists()) throw new Error('Tournament not found while calculating scores.');

  const latestTournament = tournamentSnap.data();
  const picksByUid = Object.fromEntries(pickSnap.docs.map(d => [d.id, d.data()]));
  const completed = gameSnap.docs
    .map(d => ({ id: d.id, ...d.data() }))
    .filter(g => g.status === 'complete' && g.winner);

  const pointsForGame = g => {
    if (g.stage === 'group') return Number(latestTournament.scoring?.groupStage ?? 0);
    if (g.stage === 'knockout') return Number(latestTournament.scoring?.[`round-${g.round}`] ?? 0);
    if (g.stage === 'wb') return Number(latestTournament.scoring?.[`wb-${g.round}`] ?? 0);
    if (g.stage === 'lb') return Number(latestTournament.scoring?.[`lb-${g.round}`] ?? 0);
    if (g.stage === 'gf') return Number(latestTournament.scoring?.grandFinal ?? 0);
    return 0;
  };

  const scoredRows = participantSnap.docs.map(pdoc => {
    const participant = pdoc.data();
    const participantPicks = picksByUid[pdoc.id] || {};
    const picks = participantPicks.picks || {};
    let points = 0;

    completed.forEach(g => {
      const pick = picks[g.id];
      // Group picks are stored as A/B/D, and group winners use the same values.
      // Knockout and double-elimination winners are stored as team names, while
      // participant picks are stored as A/B, so translate the selected side.
      const pickedWinner = g.stage === 'group'
        ? pick
        : pick === 'A' ? g.teamA : pick === 'B' ? g.teamB : pick;
      if (pickedWinner && pickedWinner === g.winner) points += pointsForGame(g);
    });

    if (latestTournament.champion && participantPicks.championPick === latestTournament.champion) {
      points += Number(latestTournament.scoring?.champion ?? 0);
    }
    return {
      uid: pdoc.id,
      ref: pdoc.ref,
      displayName: participant.displayName || 'Player',
      role: participant.role || 'player',
      points
    };
  });

  // Keep participant records and picks private. Publish only leaderboard fields.
  // Each participant uses two writes, so commit in chunks below 500 writes.
  for (let i = 0; i < scoredRows.length; i += 200) {
    const batch = writeBatch(db);
    scoredRows.slice(i, i + 200).forEach(row => {
      batch.update(row.ref, { points: row.points, updatedAt: serverTimestamp() });
      batch.set(doc(db, 'tournaments', currentTournamentId, 'leaderboard', row.uid), {
        uid: row.uid,
        displayName: row.displayName,
        role: row.role,
        points: row.points,
        updatedAt: serverTimestamp()
      });
    });
    await batch.commit();
  }

  // Publish only after every leaderboard entry has been written successfully.
  await updateDoc(tournamentRef, {
    leaderboardPublished: true,
    leaderboardUpdatedAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });
}
async function toggleLock() {
  if (!isAdmin() || tournament.status === 'complete') return;
  const next = tournament.status === 'open' ? 'locked' : 'open';
  try {
    await updateDoc(doc(db, 'tournaments', currentTournamentId), { status: next, updatedAt: serverTimestamp() });
    tournament.status = next; renderTournament();
    setStatus(next === 'locked' ? 'Picks are now locked. Enter the official results below.' : 'Picks are open again.', 'success');
  } catch (err) { setStatus(err.message, 'error'); }
}
async function signOutUser() {
  await signOut(auth); tournament = null; games = []; currentTournamentId = null; myPicks = {}; myChampionPick = '';
  show('tournament', false); show('myTournamentsCard', false); setStatus('Signed out.', 'success');
}

function updateTeamCountOptions() {
  const option12 = [...$('teamCount').options].find(o => Number(o.value) === 12);
  if (!option12) return;
  option12.disabled = $('format').value !== 'single';
  if (option12.disabled && Number($('teamCount').value) === 12) $('teamCount').value = '16';
}
$('format').addEventListener('change', () => { updateTeamCountOptions(); showGroupSettings(); buildScoringInputs(); });
$('teamCount').addEventListener('change', buildScoringInputs);
updateTeamCountOptions();
$('groupCount').addEventListener('change', buildScoringInputs);
$('advancePerGroup').addEventListener('change', buildScoringInputs);
$('createBtn').addEventListener('click', createTournament);
$('joinBtn').addEventListener('click', joinTournament);
$('authBtn').addEventListener('click', authenticate);
$('authToggle').addEventListener('click', () => setAuthMode(authMode === 'signup' ? 'login' : 'signup'));
$('signOutBtn').addEventListener('click', signOutUser);
$('lockBtn').addEventListener('click', toggleLock);
$('resetBtn').addEventListener('click', () => { tournament = null; games = []; currentTournamentId = null; show('tournament', false); });
document.querySelectorAll('.tab').forEach(btn => btn.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
  btn.classList.add('active'); $(btn.dataset.tab).classList.add('active');
  if (btn.dataset.tab === 'leaderboard') renderLeaderboard();
}));

$('saveTournamentSettingsBtn').addEventListener('click', saveTournamentSettings);
$('saveTeamsBtn').addEventListener('click', saveTeamNames);
$('copyCodeBtn').addEventListener('click', copyJoinCode);
$('copyInviteBtn').addEventListener('click', copyInviteLink);
$('shareInviteBtn').addEventListener('click', shareInviteLink);
$('refreshParticipantsBtn').addEventListener('click', loadParticipants);

setAuthMode('login'); showGroupSettings(); buildScoringInputs();
onAuthStateChanged(auth, async user => {
  currentUser = user; updateAuthUI();
  if (user) { try { await ensureUserProfile(user); await loadMyTournaments(); await processPendingInvite(); if (!currentTournamentId) setStatus('Firebase connected · Signed in as ' + displayName() + '.', 'success'); } catch (err) { setStatus(err.message, 'error'); } }
});
