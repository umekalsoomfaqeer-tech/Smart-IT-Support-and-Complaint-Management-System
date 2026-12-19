import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, Archive, Bell, BookOpen, Check, ChevronRight, CircleHelp, Clock3, Cpu,
  FileText, Filter,
  LayoutDashboard, LifeBuoy, Menu, MoreHorizontal, Plus, Search, Settings2,
  ShieldCheck, TicketCheck, Users, Wifi, X,
} from 'lucide-react';

const API_BASE = 'http://127.0.0.1:8000';

async function apiRequest(path, options = {}) {
  const { skipAuth, ...requestOptions } = options;
  const token = localStorage.getItem('northstar-session');
  const headers = { 'Content-Type': 'application/json', ...requestOptions.headers };
  if (!skipAuth && token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`${API_BASE}${path}`, {
    ...requestOptions,
    headers,
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw new Error(detail.detail || `Request failed (${response.status})`);
  }
  return response.json();
}

function relativeTime(value) {
  const elapsed = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 60000));
  if (elapsed < 1) return 'Just now';
  if (elapsed < 60) return `${elapsed} min ago`;
  if (elapsed < 1440) return `${Math.floor(elapsed / 60)} hr${elapsed >= 120 ? 's' : ''} ago`;
  return `${Math.floor(elapsed / 1440)} day${elapsed >= 2880 ? 's' : ''} ago`;
}

const navGroups = [
  { label: 'WORKSPACE', items: [{ label: 'Overview', icon: LayoutDashboard }, { label: 'All tickets', icon: TicketCheck, count: true }, { label: 'My assignments', icon: FileText, count: true }, { label: 'Team inbox', icon: Users }] },
  { label: 'MANAGE', items: [{ label: 'Knowledge base', icon: BookOpen }, { label: 'Service health', icon: Activity }] },
];
const deskTips = ['Use / or Ctrl/⌘ K to jump to ticket search.', 'Add the device name and error message to speed up troubleshooting.', 'Set a ticket to Waiting when you need more information from the requester.', 'Check the knowledge base before submitting a common request.'];

function App() {
  const today = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(new Date()).toUpperCase();
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const [tickets, setTickets] = useState([]);
  const [users, setUsers] = useState([]);
  const [articles, setArticles] = useState([]);
  const [activity, setActivity] = useState([]);
  const [health, setHealth] = useState({ status: 'checking', database: 'checking' });
  const [showAllActivity, setShowAllActivity] = useState(false);
  const [summary, setSummary] = useState({ open_tickets: 0, resolved_this_week: 0, unassigned_tickets: 0, waiting_tickets: 0, high_priority_tickets: 0 });
  const [activeNav, setActiveNav] = useState('Overview');
  const [query, setQuery] = useState('');
  const [tipIndex, setTipIndex] = useState(0);
  const searchRef = useRef(null);
  const [filter, setFilter] = useState('All tickets');
  const [queueView, setQueueView] = useState('all');
  const [archivedMode, setArchivedMode] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showNotifications, setShowNotifications] = useState(false);
  const [lastSeenAt, setLastSeenAt] = useState(new Date().toISOString());
  const [showProfileMenu, setShowProfileMenu] = useState(false);
  const [mobileNav, setMobileNav] = useState(false);
  const [toast, setToast] = useState('');
  const [apiError, setApiError] = useState('');
  const [selectedTicket, setSelectedTicket] = useState(null);
  const [comments, setComments] = useState([]);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [commentError, setCommentError] = useState('');
  const [selectedArticle, setSelectedArticle] = useState(null);
  const [articleQuery, setArticleQuery] = useState('');
  const [articleCategory, setArticleCategory] = useState('All topics');
  const [currentUser, setCurrentUser] = useState(null);
  const [authMode, setAuthMode] = useState('login');
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState('');

  useEffect(() => {
    const token = localStorage.getItem('northstar-session');
    if (!token) { setAuthLoading(false); return; }
    apiRequest('/api/auth/me').then(setCurrentUser).catch(() => {
      localStorage.removeItem('northstar-session');
      setCurrentUser(null);
    }).finally(() => setAuthLoading(false));
  }, []);

  useEffect(() => {
    if (!currentUser) return;
    setLastSeenAt(localStorage.getItem(`northstar-notifications-seen-${currentUser.id}`) || new Date().toISOString());
  }, [currentUser]);

  async function refreshDashboard() {
    try {
      const [ticketData, summaryData, activityData, articleData, userData] = await Promise.all([
        apiRequest(`/api/tickets${archivedMode ? '?archived=true' : ''}`), apiRequest('/api/summary'),
        apiRequest(`/api/activity?limit=${showAllActivity ? 100 : 5}`),
        apiRequest('/api/articles'),
        currentUser?.role !== 'requester' ? apiRequest('/api/users') : Promise.resolve([]),
      ]);
      const healthData = await apiRequest('/health');
      setTickets(ticketData);
      setSummary(summaryData);
      setActivity(activityData);
      setArticles(articleData);
      setUsers(userData);
      setHealth(healthData);
      setApiError('');
    } catch (error) {
      setApiError(error.message);
      setHealth({ status: 'unavailable', database: 'unavailable' });
    }
  }

  useEffect(() => {
    if (!currentUser) return undefined;
    refreshDashboard();
    const timer = window.setInterval(refreshDashboard, 30000);
    return () => window.clearInterval(timer);
  }, [showAllActivity, currentUser, archivedMode]);

  useEffect(() => {
    function handleShortcut(event) {
      const target = event.target;
      const isTyping = target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
      if ((event.key.toLowerCase() === 'k' && (event.ctrlKey || event.metaKey)) || (event.key === '/' && !isTyping)) {
        event.preventDefault();
        searchRef.current?.focus();
      }
    }
    window.addEventListener('keydown', handleShortcut);
    return () => window.removeEventListener('keydown', handleShortcut);
  }, []);

  const filteredTickets = useMemo(() => tickets.filter((ticket) => {
    const matchesQuery = `${ticket.id} ${ticket.title} ${ticket.requester} ${ticket.category}`.toLowerCase().includes(query.toLowerCase());
    const matchesFilter = filter === 'All tickets' || ticket.status === filter;
    const matchesView = queueView === 'mine' ? (currentUser?.role === 'requester' ? ticket.requester === currentUser.full_name : ticket.assignee === currentUser?.full_name)
      : queueView === 'unassigned' ? ticket.assignee === 'Unassigned'
        : queueView === 'high' ? ticket.priority === 'High' && ticket.status !== 'Resolved'
          : queueView === 'waiting' ? ticket.status === 'Waiting' : true;
    return matchesQuery && matchesFilter && matchesView;
  }), [tickets, query, filter, queueView, currentUser]);

  const filteredArticles = useMemo(() => articles.filter((article) => {
    const matchesQuery = `${article.title} ${article.summary} ${article.content}`.toLowerCase().includes(articleQuery.toLowerCase());
    return matchesQuery && (articleCategory === 'All topics' || article.category === articleCategory);
  }), [articles, articleQuery, articleCategory]);
  const unreadNotifications = activity.filter((item) => new Date(item.created_at) > new Date(lastSeenAt)).length;

  function toggleNotifications() {
    const next = !showNotifications;
    setShowNotifications(next);
    if (next) {
      const now = new Date().toISOString();
      localStorage.setItem(`northstar-notifications-seen-${currentUser?.id}`, now);
      setLastSeenAt(now);
    }
  }

  async function authenticate(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const payload = { email: form.get('email').toString().trim(), password: form.get('password').toString() };
    if (authMode === 'register') payload.full_name = form.get('full_name').toString().trim();
    try {
      const result = await apiRequest(`/api/auth/${authMode}`, { method: 'POST', skipAuth: true, body: JSON.stringify(payload) });
      localStorage.setItem('northstar-session', result.access_token);
      setAuthError('');
      setCurrentUser(result.user);
    } catch (error) { setAuthError(error.message); }
  }

  async function signOut() {
    await apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => {});
    localStorage.removeItem('northstar-session');
    setCurrentUser(null);
    setShowProfileMenu(false);
  }

  async function changePassword(event) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    try {
      await apiRequest('/api/auth/change-password', { method: 'POST', body: JSON.stringify({ current_password: form.get('current_password').toString(), new_password: form.get('new_password').toString() }) });
      formElement.reset();
      setToast('Password updated');
    } catch (error) { setApiError(error.message); }
  }

  async function updateUserRole(userId, role) {
    try {
      await apiRequest(`/api/users/${userId}/role`, { method: 'PATCH', body: JSON.stringify({ role }) });
      await refreshDashboard();
      setToast('Team role updated');
    } catch (error) { setApiError(error.message); }
  }

  async function openTicket(ticket) {
    setSelectedTicket(ticket);
    setComments([]);
    setCommentError('');
    setCommentsLoading(true);
    try { setComments(await apiRequest(`/api/tickets/${ticket.ticket_pk}/comments`)); }
    catch (error) { setCommentError(error.message); }
    finally { setCommentsLoading(false); }
  }

  async function addComment(event) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const body = form.get('body').toString().trim();
    if (!body || !selectedTicket) return;
    try {
      const comment = await apiRequest(`/api/tickets/${selectedTicket.ticket_pk}/comments`, { method: 'POST', body: JSON.stringify({ body }) });
      setComments((current) => [...current, comment]);
      formElement.reset();
      setCommentError('');
      await refreshDashboard();
    } catch (error) { setCommentError(error.message); }
  }

  async function addTicket(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const title = form.get('title').toString().trim();
    if (!title) return;
    try {
      await apiRequest('/api/tickets', { method: 'POST', body: JSON.stringify({ title, category: form.get('category').toString(), priority: form.get('priority').toString(), description: form.get('description').toString() }) });
      await refreshDashboard();
      setShowNew(false);
      setToast('Support request saved');
      window.setTimeout(() => setToast(''), 2600);
    } catch (error) {
      setApiError(error.message);
    }
  }

  async function saveTicketChanges(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const updated = await apiRequest(`/api/tickets/${selectedTicket.ticket_pk}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: form.get('status'), priority: form.get('priority'), assignee_id: form.get('assignee_id') === 'legacy' ? -1 : form.get('assignee_id') === '' ? null : Number(form.get('assignee_id')) }),
      });
      setTickets((current) => current.map((ticket) => ticket.ticket_pk === updated.ticket_pk ? updated : ticket));
      setSelectedTicket(null);
      await refreshDashboard();
      setToast(`${updated.id} updated`);
      window.setTimeout(() => setToast(''), 2600);
    } catch (error) {
      setApiError(error.message);
    }
  }

  async function cancelRequest() {
    if (!selectedTicket || !window.confirm('Withdraw this support request? Its history will remain available to the support team.')) return;
    try {
      const cancelled = await apiRequest(`/api/tickets/${selectedTicket.ticket_pk}`, { method: 'DELETE' });
      setSelectedTicket(cancelled);
      setTickets((current) => current.map((ticket) => ticket.ticket_pk === cancelled.ticket_pk ? cancelled : ticket));
      setCommentError('');
      await refreshDashboard();
      setToast(`${cancelled.id} withdrawn`);
    } catch (error) { setCommentError(error.message); }
  }

  async function changeArchiveState() {
    if (!selectedTicket) return;
    const action = selectedTicket.archived_at ? 'restore' : 'archive';
    try {
      const path = action === 'archive' ? `/api/tickets/${selectedTicket.ticket_pk}/archive` : `/api/tickets/${selectedTicket.ticket_pk}/restore`;
      await apiRequest(path, { method: 'POST' });
      setSelectedTicket(null);
      await refreshDashboard();
      setToast(action === 'archive' ? 'Ticket moved to archive' : 'Ticket restored to active queue');
    } catch (error) { setApiError(error.message); }
  }

  async function permanentlyDeleteTicket() {
    if (!selectedTicket || currentUser?.role !== 'admin') return;
    const ticketCode = selectedTicket.id;
    if (!window.confirm(`Permanently delete ${ticketCode}? This also removes its comments and activity history and cannot be undone.`)) return;
    try {
      await apiRequest(`/api/tickets/${selectedTicket.ticket_pk}/permanent`, { method: 'DELETE' });
      setSelectedTicket(null);
      await refreshDashboard();
      setToast(`${ticketCode} permanently deleted`);
      window.setTimeout(() => setToast(''), 2600);
    } catch (error) { setApiError(error.message); }
  }

  if (authLoading) return <div className="auth-loading"><div className="brand-mark"><LifeBuoy size={21} /></div><span>Checking your session…</span></div>;
  if (!currentUser) return <AuthScreen mode={authMode} setMode={(mode) => { setAuthMode(mode); setAuthError(''); }} error={authError} onSubmit={authenticate} />;

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileNav ? 'sidebar-open' : ''}`}>
        <div className="brand"><div className="brand-mark"><LifeBuoy size={21} strokeWidth={2.3} /></div><div className="brand-copy"><strong>northstar</strong><span>SERVICE DESK</span></div><button className="icon-button close-nav" onClick={() => setMobileNav(false)} aria-label="Close navigation"><X size={18} /></button></div>
        <div className="workspace-switch"><span className="workspace-avatar">A</span><span className="workspace-label"><strong>Acme Studio</strong><small>IT Operations</small></span></div>
        <div className="nav-scroll">
          {navGroups.map((group) => <div className="nav-group" key={group.label}><div className="nav-caption">{group.label}</div>{group.items.filter(({ label }) => currentUser.role !== 'requester' || label !== 'Team inbox').map(({ label, icon: Icon, count }) => <button key={label} className={`nav-link ${activeNav === label ? 'active' : ''}`} onClick={() => { setActiveNav(label); setArchivedMode(false); setFilter('All tickets'); setQueueView(label === 'My assignments' ? 'mine' : label === 'Team inbox' ? 'unassigned' : 'all'); setMobileNav(false); }}><Icon size={18} strokeWidth={1.8} /><span>{label === 'My assignments' && currentUser.role === 'requester' ? 'My requests' : label}</span>{count && <span className="nav-count">{label === 'All tickets' ? tickets.length : label === 'My assignments' && currentUser.role === 'requester' ? tickets.length : label === 'My assignments' ? tickets.filter((ticket) => ticket.assignee === currentUser.full_name).length : count}</span>}</button>)}</div>)}
          <div className="nav-group"><div className="nav-caption">RECORDS</div><button className={`nav-link ${activeNav === 'Archived tickets' ? 'active' : ''}`} onClick={() => { setActiveNav('Archived tickets'); setArchivedMode(true); setFilter('All tickets'); setQueueView('all'); setMobileNav(false); }}><Archive size={18} strokeWidth={1.8} /><span>Archived tickets</span></button></div>
          <div className="nav-group"><div className="nav-caption">QUICK LINKS</div><button className="quick-link" onClick={() => { setActiveNav('High priority'); setArchivedMode(false); setQueueView('high'); setFilter('All tickets'); }}><span className="quick-dot green-dot" />High priority<span className="quick-value">{summary.high_priority_tickets}</span></button><button className="quick-link" onClick={() => { setActiveNav('Waiting tickets'); setArchivedMode(false); setQueueView('waiting'); setFilter('All tickets'); }}><span className="quick-dot amber-dot" />Waiting tickets<span className="quick-value">{summary.waiting_tickets}</span></button></div>
        </div>
        <div className="sidebar-bottom"><div className="help-card"><div className="help-icon"><CircleHelp size={17} /></div><strong>Need a hand?</strong><p>Visit the help center for quick answers.</p><button onClick={() => { setActiveNav('Knowledge base'); setArchivedMode(false); }}>Open help center <ChevronRight size={14} /></button></div><button className={`nav-link settings-link ${activeNav === 'Settings' ? 'active' : ''}`} onClick={() => { setActiveNav('Settings'); setArchivedMode(false); }}><Settings2 size={18} /><span>Settings</span></button><div className="profile-row"><div className="profile-avatar">{initialsFor(currentUser.full_name)}</div><div className="profile-name"><strong>{currentUser.full_name}</strong><small>{roleLabel(currentUser.role)}</small></div><button className="icon-button profile-options" onClick={() => setShowProfileMenu(true)} aria-label="Open account menu"><MoreHorizontal size={18} /></button></div></div>
      </aside>

      <main className="main-area">
        <header className="topbar"><div className="topbar-left"><button className="icon-button mobile-menu" onClick={() => setMobileNav(true)} aria-label="Open navigation"><Menu size={19} /></button><div className="breadcrumbs"><span>Workspace</span><ChevronRight size={14} /><strong>{activeNav}</strong></div></div><div className="topbar-actions"><label className="global-search"><Search size={16} /><input ref={searchRef} placeholder="Search tickets..." value={query} onChange={(event) => setQuery(event.target.value)} /><kbd>⌘ K</kbd></label><button className="icon-button notification-button" aria-label="Notifications" aria-expanded={showNotifications} onClick={toggleNotifications}><Bell size={18} />{unreadNotifications > 0 && <i />}</button>{showNotifications && <div className="notification-popover"><div className="notification-popover-heading"><strong>Recent activity</strong><button onClick={() => setShowNotifications(false)} aria-label="Close notifications"><X size={14} /></button></div>{activity.length ? activity.slice(0, 5).map((item) => <button className="notification-item" key={item.id} onClick={() => { const ticket = tickets.find((candidate) => item.detail.startsWith(candidate.id)); if (ticket) openTicket(ticket); else setToast(item.detail); setShowNotifications(false); }}><span className={`person-avatar ${item.color}`}>{item.initials}</span><span><strong>{item.name}</strong> {item.action}<small>{item.detail}</small></span><time>{relativeTime(item.created_at)}</time></button>) : <p className="notification-empty">No activity yet.</p>}</div>}<div className="topbar-divider" /><button className="top-avatar" onClick={() => setShowProfileMenu((open) => !open)} aria-label="Open user menu">{initialsFor(currentUser.full_name)}</button>{showProfileMenu && <div className="profile-popover"><strong>{currentUser.full_name}</strong><span>{currentUser.email}</span><button onClick={() => { setActiveNav('Settings'); setShowProfileMenu(false); }}>Account settings</button><button onClick={signOut}>Sign out</button></div>}</div></header>

        <div className="page-content">
          {activeNav !== 'Settings' && activeNav !== 'Service health' && <div className="welcome-row"><div><div className="eyebrow"><span className="live-indicator" /> {today}</div><h1>{activeNav === 'Overview' ? `${greeting}, ${currentUser.full_name.split(' ')[0]}` : activeNav === 'My assignments' && currentUser.role === 'requester' ? 'My requests' : activeNav}</h1><p className="page-subtitle">{activeNav === 'Knowledge base' ? 'Practical answers for common IT requests.' : activeNav === 'My assignments' ? currentUser.role === 'requester' ? 'Tickets you have submitted.' : 'Tickets assigned to you.' : activeNav === 'Team inbox' ? 'Unassigned tickets ready for your team.' : activeNav === 'High priority' ? 'High priority tickets that need attention.' : activeNav === 'Waiting tickets' ? 'Tickets currently waiting for a response.' : 'Here’s what’s happening across your service desk today.'}</p></div><button className="primary-button" onClick={() => setShowNew(true)}><Plus size={17} strokeWidth={2.4} /> Create ticket</button></div>}
          {apiError && <div className="api-error" role="alert">Can’t reach the support API: {apiError}. Start the backend to load and save tickets.</div>}

          {activeNav === 'Knowledge base' ? <KnowledgeBase articles={filteredArticles} query={articleQuery} onQueryChange={setArticleQuery} category={articleCategory} onCategoryChange={setArticleCategory} onSelect={setSelectedArticle} /> : activeNav === 'Settings' ? <SettingsPage currentUser={currentUser} users={users} onPasswordChange={changePassword} onRoleChange={updateUserRole} apiError={apiError} /> : activeNav === 'Service health' ? <ServiceHealthPage health={health} onRefresh={refreshDashboard} /> : <>
          <section className="metrics-grid" aria-label="Service desk metrics">
            <Metric label="Open tickets" value={String(summary.open_tickets)} note="Active across all statuses" icon={TicketCheck} tone="blue" />
            <Metric label="Resolved this week" value={String(summary.resolved_this_week)} note="Resolved in the last 7 days" icon={ShieldCheck} tone="green" />
            <Metric label="Unassigned tickets" value={String(summary.unassigned_tickets)} note="Waiting for an owner" icon={Clock3} tone="amber" />
            <Metric label="Waiting on response" value={String(summary.waiting_tickets)} note="Currently marked waiting" icon={Activity} tone="violet" />
          </section>

          <section className="content-grid">
            <div className="panel tickets-panel"><div className="panel-heading"><div><div className="section-kicker">{archivedMode ? 'RETAINED RECORDS' : 'YOUR QUEUE'}</div><h2>{archivedMode ? 'Archived tickets' : queueView === 'mine' ? 'My assignments' : queueView === 'unassigned' ? 'Team inbox' : queueView === 'high' ? 'High priority' : queueView === 'waiting' ? 'Waiting tickets' : 'Recent tickets'} <span className="heading-count">{filteredTickets.length}</span></h2></div><button className="text-button" onClick={() => { setActiveNav('All tickets'); setArchivedMode(false); setFilter('All tickets'); setQueueView('all'); }}>View all tickets <ChevronRight size={15} /></button></div>
              <div className="table-toolbar"><div className="ticket-tabs"><button className={filter === 'All tickets' ? 'selected' : ''} onClick={() => setFilter('All tickets')}>All tickets <span>{tickets.length}</span></button><button className={filter === 'Open' ? 'selected' : ''} onClick={() => setFilter('Open')}>Open</button><button className={filter === 'In progress' ? 'selected' : ''} onClick={() => setFilter('In progress')}>In progress</button></div><label className="filter-select"><Filter size={14} /><select value={filter} onChange={(event) => setFilter(event.target.value)} aria-label="Filter tickets by status"><option>All tickets</option><option>Open</option><option>In progress</option><option>Waiting</option><option>Resolved</option>{(currentUser.role === 'requester' || archivedMode) && <option>Cancelled</option>}</select></label></div>
              <div className="ticket-table-wrap"><table className="ticket-table"><thead><tr><th>REQUEST</th><th>REQUESTER</th><th>PRIORITY</th><th>STATUS</th><th>ASSIGNEE</th><th></th></tr></thead><tbody>{filteredTickets.map((ticket) => <tr key={ticket.id} onClick={() => openTicket(ticket)}><td><div className="request-cell"><span className="ticket-id">{ticket.id}</span><strong>{ticket.title}</strong><small>{ticket.category} <span>·</span> {relativeTime(ticket.created_at)}</small></div></td><td><div className="person-cell"><span className={`person-avatar ${ticket.color}`}>{ticket.initials}</span><span>{ticket.requester}</span></div></td><td><span className={`priority priority-${ticket.priority.toLowerCase()}`}><i />{ticket.priority}</span></td><td><span className={`status status-${ticket.status.toLowerCase().replace(' ', '-')}`}>{ticket.status}</span></td><td><span className={ticket.assignee === 'Unassigned' ? 'unassigned' : 'assignee'}>{ticket.assignee === 'Unassigned' ? <><span className="assign-plus">+</span> Assign</> : ticket.assignee}</span></td><td><button className="row-more" aria-label={`Edit ${ticket.id}`} onClick={(event) => { event.stopPropagation(); openTicket(ticket); }}><MoreHorizontal size={17} /></button></td></tr>)}</tbody></table>{filteredTickets.length === 0 && <div className="empty-state">{apiError ? 'Start the API to load tickets.' : 'No tickets match this search.'}</div>}</div>
              <div className="panel-footer"><span>Showing <strong>{filteredTickets.length}</strong> of <strong>{tickets.length}</strong> tickets</span><button onClick={() => { setActiveNav('All tickets'); setArchivedMode(false); setFilter('All tickets'); setQueueView('all'); }}>View ticket queue <ChevronRight size={14} /></button></div>
            </div>

            <div className="right-column"><div className="panel activity-panel"><div className="panel-heading compact"><div><div className="section-kicker">LIVE UPDATES</div><h2>Team activity</h2></div><button className="icon-button small-more" aria-label="Refresh team activity" onClick={refreshDashboard}><Activity size={16} /></button></div><div className="activity-list">{activity.map((item) => <ActivityItem key={item.id} initials={item.initials} color={item.color} name={item.name} action={item.action} detail={item.detail} time={relativeTime(item.created_at)} />)}{activity.length === 0 && <div className="empty-state">No ticket activity yet.</div>}</div><button className="activity-footer" onClick={() => setShowAllActivity((current) => !current)}>{showAllActivity ? 'Show recent activity' : 'See all activity'} <ChevronRight size={14} /></button></div>
              <div className="health-card"><div className="health-top"><div className="health-icon"><Wifi size={18} /></div><span className="operational-pill"><i className={health.status === 'ok' ? '' : 'health-offline'} />{health.status === 'ok' ? 'Operational' : health.status === 'checking' ? 'Checking...' : 'Unavailable'}</span></div><h3>Service health</h3><p>Live status checked every 30 seconds.</p><div className="service-list"><div><span><span className="service-dot" />Support API</span><span>{health.status === 'ok' ? 'Operational' : health.status === 'checking' ? 'Checking' : 'Unavailable'}</span></div><div><span><span className={`service-dot ${health.database === 'connected' ? '' : 'health-dot-offline'}`} />Ticket database</span><span>{health.database === 'connected' ? 'Connected' : health.database === 'checking' ? 'Checking' : 'Unavailable'}</span></div></div><div className="uptime-row">Health endpoint <span>Refreshes automatically</span></div></div>
              <div className="tip-card"><div className="tip-icon"><Cpu size={17} /></div><div><strong>Desk tip</strong><p>{deskTips[tipIndex]}</p></div><button onClick={() => setTipIndex((index) => (index + 1) % deskTips.length)} aria-label="Show next tip"><ChevronRight size={15} /></button></div>
            </div>
          </section>
          </>}
          <footer className="page-footer"><span>© {new Date().getFullYear()} Northstar Service Desk</span><div><button onClick={() => { setActiveNav('Knowledge base'); setArchivedMode(false); }}>Help center</button><button onClick={() => { setActiveNav('Service health'); setArchivedMode(false); }}>System status <span className="footer-status" /></button><span>v1.0.0</span></div></footer>
        </div>
      </main>

      {showNew && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowNew(false); }}><section className="ticket-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div className="modal-heading"><div><span className="section-kicker">NEW REQUEST</span><h2 id="modal-title">Create a support ticket</h2><p>Tell us what you need help with and we’ll get right on it.</p></div><button className="icon-button" onClick={() => setShowNew(false)} aria-label="Close"><X size={18} /></button></div><form onSubmit={addTicket}><label>What do you need help with?<input name="title" required placeholder="e.g. I can’t connect to the office Wi-Fi" autoFocus /></label><div className="form-row"><label>Category<select name="category"><option>Hardware</option><option>Software</option><option>Network</option><option>Access &amp; permissions</option><option>Email &amp; collaboration</option><option>Other</option></select></label><label>Priority<select name="priority"><option>Low</option><option selected>Medium</option><option>High</option></select></label></div><label>Description<textarea name="description" placeholder="Add details that will help us resolve your request..." rows="4" /></label><div className="modal-actions"><button type="button" className="secondary-button" onClick={() => setShowNew(false)}>Cancel</button><button type="submit" className="primary-button"><Plus size={16} /> Submit ticket</button></div></form></section></div>}
      {selectedTicket && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedTicket(null); }}><section className="ticket-modal" role="dialog" aria-modal="true" aria-labelledby="detail-title"><div className="modal-heading"><div><span className="section-kicker">{selectedTicket.id} · {selectedTicket.category}</span><h2 id="detail-title">{selectedTicket.title}</h2><p>Submitted by {selectedTicket.requester} · {relativeTime(selectedTicket.created_at)}</p></div><button className="icon-button" onClick={() => setSelectedTicket(null)} aria-label="Close"><X size={18} /></button></div><p className="ticket-description">{selectedTicket.description || 'No additional description was provided.'}</p>{currentUser.role === 'requester' ? <div className="ticket-readonly"><p><strong>Status</strong><span>{selectedTicket.status}</span></p><p><strong>Priority</strong><span>{selectedTicket.priority}</span></p><p><strong>Assigned to</strong><span>{selectedTicket.assignee}</span></p><small>{selectedTicket.archived_at ? 'This request is archived. Restore it to return it to your active requests.' : selectedTicket.status === 'Cancelled' ? 'This request has been withdrawn. Its history is retained.' : 'You can archive this request, or withdraw it if it is unresolved.'}</small>{selectedTicket.archived_at ? <button type="button" className="secondary-button cancel-request-button" onClick={changeArchiveState}>Restore request</button> : selectedTicket.status !== 'Cancelled' && <><button type="button" className="secondary-button cancel-request-button" onClick={changeArchiveState}>Archive request</button>{selectedTicket.status !== 'Resolved' && <button type="button" className="secondary-button cancel-request-button" onClick={cancelRequest}>Withdraw request</button>}</>}</div> : selectedTicket.archived_at ? <div className="ticket-readonly"><p><strong>Record</strong><span>Archived</span></p><small>This ticket is retained for reference. Restore it to continue editing or replying.</small><button type="button" className="secondary-button cancel-request-button" onClick={changeArchiveState}>Restore ticket</button></div> : <form onSubmit={saveTicketChanges}><div className="form-row"><label>Status<select name="status" defaultValue={selectedTicket.status}><option>Open</option><option>In progress</option><option>Waiting</option><option>Resolved</option></select></label><label>Priority<select name="priority" defaultValue={selectedTicket.priority}><option>Low</option><option>Medium</option><option>High</option></select></label></div><label>Assign to<select name="assignee_id" defaultValue={users.find((member) => member.full_name === selectedTicket.assignee)?.id?.toString() || (selectedTicket.assignee === 'Unassigned' ? '' : 'legacy')}><option value="">Unassigned</option>{users.filter((member) => member.role === 'admin' || member.role === 'agent').map((member) => <option key={member.id} value={member.id}>{member.full_name} · {roleLabel(member.role)}</option>)}{selectedTicket.assignee !== 'Unassigned' && !users.some((member) => member.full_name === selectedTicket.assignee && (member.role === 'admin' || member.role === 'agent')) && <option value="legacy">Keep current assignment: {selectedTicket.assignee}</option>}</select></label><div className="modal-actions"><button type="button" className="secondary-button" onClick={() => setSelectedTicket(null)}>Close</button><button type="button" className="secondary-button" onClick={changeArchiveState}>Archive ticket</button><button type="submit" className="primary-button">Save changes</button></div></form>}{currentUser.role === 'admin' && <div className="permanent-delete-row"><button type="button" className="permanent-delete-button" onClick={permanentlyDeleteTicket}>Permanently delete ticket</button><small>Administrators only. This cannot be undone.</small></div>}<section className="comments-section"><div className="comments-heading"><h3>Conversation</h3><span>{comments.length} {comments.length === 1 ? 'reply' : 'replies'}</span></div>{commentsLoading ? <p className="comments-empty">Loading conversation…</p> : comments.length === 0 ? <p className="comments-empty">No replies yet. Add context or ask a follow-up question.</p> : <div className="comment-list">{comments.map((comment) => <article className="comment-item" key={comment.id}><div className="comment-top"><span className="person-avatar blue">{initialsFor(comment.name)}</span><strong>{comment.name}</strong><span className="comment-role">{roleLabel(comment.role)}</span><time>{relativeTime(comment.created_at)}</time></div><p>{comment.body}</p></article>)}</div>}{commentError && <div className="auth-error">{commentError}</div>}{!selectedTicket.archived_at && selectedTicket.status !== 'Cancelled' && selectedTicket.status !== 'Resolved' && <form className="comment-form" onSubmit={addComment}><label htmlFor="ticket-reply">Add a reply</label><textarea id="ticket-reply" name="body" rows="3" maxLength="5000" required placeholder="Write a reply or add more details…" /><div><small>Replies are visible to the requester and support team.</small><button type="submit" className="primary-button">Send reply</button></div></form>}</section></section></div>}
      {selectedArticle && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedArticle(null); }}><article className="article-modal" role="dialog" aria-modal="true" aria-labelledby="article-title"><div className="modal-heading"><div><span className="article-category">{selectedArticle.category}</span><h2 id="article-title">{selectedArticle.title}</h2><p>{selectedArticle.summary}</p></div><button className="icon-button" onClick={() => setSelectedArticle(null)} aria-label="Close article"><X size={18} /></button></div><div className="article-content">{selectedArticle.content}</div><div className="modal-actions"><button className="secondary-button" onClick={() => setSelectedArticle(null)}>Back to articles</button><button className="primary-button" onClick={() => { setSelectedArticle(null); setShowNew(true); }}><Plus size={15} /> Create a ticket</button></div></article></div>}
      {toast && <div className="toast"><span><Check size={15} /></span>{toast}<button onClick={() => setToast('')} aria-label="Dismiss"><X size={14} /></button></div>}
    </div>
  );
}

function Metric({ label, value, note, icon: Icon, tone }) {
  return <article className="metric-card"><div className="metric-top"><span>{label}</span><span className={`metric-icon ${tone}`}><Icon size={17} /></span></div><div className="metric-value">{value}</div><div className="metric-bottom"><span>{note}</span></div></article>;
}

function ActivityItem({ initials, color, name, action, detail, time }) {
  return <div className="activity-item"><span className={`person-avatar ${color}`}>{initials}</span><div className="activity-copy"><p><strong>{name}</strong> {action}</p><span>{detail}</span></div><time>{time}</time></div>;
}

function KnowledgeBase({ articles, query, onQueryChange, category, onCategoryChange, onSelect }) {
  const categories = ['All topics', ...new Set(articles.map((article) => article.category))];
  return <section className="knowledge-base-panel"><div className="kb-toolbar"><label className="kb-search"><Search size={17} /><input value={query} onChange={(event) => onQueryChange(event.target.value)} placeholder="Search help articles..." /></label><select value={category} onChange={(event) => onCategoryChange(event.target.value)} aria-label="Filter articles by topic">{categories.map((item) => <option key={item}>{item}</option>)}</select></div><div className="kb-results-heading"><span>{articles.length} helpful {articles.length === 1 ? 'article' : 'articles'}</span><span>Choose a guide to read the steps</span></div><div className="kb-grid">{articles.map((article) => <button className="article-card" key={article.id} onClick={() => onSelect(article)}><span className="article-category">{article.category}</span><strong>{article.title}</strong><span>{article.summary}</span><span className="article-read">Read guide <ChevronRight size={14} /></span></button>)}{articles.length === 0 && <div className="empty-state kb-empty">No articles match. Try a different search or topic.</div>}</div></section>;
}

function initialsFor(name = '') {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase() || 'IT';
}

function roleLabel(role) {
  return ({ admin: 'IT Administrator', agent: 'Support Agent', requester: 'Requester' })[role] || role;
}

function AuthScreen({ mode, setMode, error, onSubmit }) {
  const registering = mode === 'register';
  return <main className="auth-screen"><section className="auth-card"><div className="auth-brand"><div className="brand-mark"><LifeBuoy size={21} /></div><div><strong>northstar</strong><span>SERVICE DESK</span></div></div><span className="section-kicker">SMART IT SUPPORT</span><h1>{registering ? 'Create your account' : 'Welcome back'}</h1><p className="auth-intro">{registering ? 'Set up your account to submit and track support requests.' : 'Sign in to manage your IT support requests.'}</p>{error && <div className="auth-error" role="alert">{error}</div>}<form onSubmit={onSubmit}>{registering && <label>Full name<input name="full_name" required minLength="2" maxLength="100" autoComplete="name" placeholder="Your name" /></label>}<label>Email address<input name="email" type="email" required autoComplete="email" placeholder="you@company.com" /></label><label>Password<input name="password" type="password" required minLength="8" maxLength="128" autoComplete={registering ? 'new-password' : 'current-password'} placeholder={registering ? 'At least 8 characters' : 'Your password'} /></label><button className="primary-button auth-submit" type="submit">{registering ? 'Create account' : 'Sign in'}</button></form><p className="auth-switch">{registering ? 'Already have an account?' : 'New to the service desk?'} <button onClick={() => setMode(registering ? 'login' : 'register')}>{registering ? 'Sign in' : 'Create an account'}</button></p>{registering && <p className="auth-note">The first account becomes the administrator. New accounts start as requesters; an administrator can give support staff the agent role in Settings.</p>}</section><footer>Secure IT support for your organization</footer></main>;
}

function SettingsPage({ currentUser, users, onPasswordChange, onRoleChange, apiError }) {
  const staffCanManage = currentUser.role === 'admin';
  return <div className="settings-page"><div className="settings-heading"><span className="section-kicker">ACCOUNT &amp; TEAM</span><h1>Settings</h1><p>Manage your sign-in and service desk access.</p></div><div className="settings-grid"><section className="settings-card"><h2>Your account</h2><div className="account-summary"><span className="profile-avatar large-avatar">{initialsFor(currentUser.full_name)}</span><div><strong>{currentUser.full_name}</strong><span>{currentUser.email}</span><em>{roleLabel(currentUser.role)}</em></div></div><h3>Change password</h3><form onSubmit={onPasswordChange}><label>Current password<input name="current_password" type="password" required minLength="8" autoComplete="current-password" /></label><label>New password<input name="new_password" type="password" required minLength="8" autoComplete="new-password" /></label><button type="submit" className="primary-button">Update password</button></form></section><section className="settings-card"><h2>Team access</h2><p className="settings-description">Requesters can submit and track their own tickets. Agents manage the team queue. Administrators manage team roles.</p>{staffCanManage ? <div className="team-users">{users.map((member) => <div className="team-user-row" key={member.id}><span className="profile-avatar">{initialsFor(member.full_name)}</span><div><strong>{member.full_name}</strong><small>{member.email}</small></div><select value={member.role} onChange={(event) => onRoleChange(member.id, event.target.value)} aria-label={`Role for ${member.full_name}`}><option value="requester">Requester</option><option value="agent">Agent</option><option value="admin">Admin</option></select></div>)}{users.length === 0 && <div className="empty-state">No team accounts found.</div>}</div> : <div className="permission-note"><ShieldCheck size={19} /><span>Only administrators can change team roles. Contact your service desk administrator if you need support access.</span></div>}</section></div>{apiError && <div className="api-error" role="alert">{apiError}</div>}</div>;
}

function ServiceHealthPage({ health, onRefresh }) {
  const good = health.status === 'ok';
  return <div className="settings-page"><div className="settings-heading"><span className="section-kicker">SYSTEM STATUS</span><h1>Service health</h1><p>Live checks for the application API and ticket database.</p></div><section className="settings-card health-detail"><div className="health-detail-header"><span className={`health-large-dot ${good ? 'good' : ''}`} /><strong>{good ? 'All monitored services are operational' : health.status === 'checking' ? 'Checking services…' : 'A service is unavailable'}</strong><button className="secondary-button" onClick={onRefresh}>Refresh status</button></div><div className="health-service-row"><div className="health-icon"><Activity size={18} /></div><div><strong>Smart IT Support API</strong><span>Ticket and account endpoints</span></div><em className={good ? 'health-good' : 'health-bad'}>{good ? 'Operational' : health.status === 'checking' ? 'Checking' : 'Unavailable'}</em></div><div className="health-service-row"><div className="health-icon"><ShieldCheck size={18} /></div><div><strong>Ticket database</strong><span>Persistent SQLite storage</span></div><em className={health.database === 'connected' ? 'health-good' : 'health-bad'}>{health.database === 'connected' ? 'Connected' : health.status === 'checking' ? 'Checking' : 'Unavailable'}</em></div><p className="health-detail-note">Checks run automatically every 30 seconds while the dashboard is open.</p></section></div>;
}

export default App;
