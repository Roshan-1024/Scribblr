import { useCallback, useEffect, useRef, useState, type HTMLAttributes } from 'react';
import type { Profile } from '../lib/supabase';
import { supabase, errMsg } from '../lib/supabase';
import { WifiOff } from 'lucide-react';
import { isNetworkError, useOnline } from '../lib/connectivity';
import { localBoardIds } from '../lib/kv';
import {
  cacheDashboard, cachedDashboard,
  createBoard, createProject, deleteBoard, deleteProject, leaveBoard, listProjects, listSharedBoards,
  renameProject, reorderBoards, timeAgo, type Board, type Project,
} from '../lib/api';
import { navigate } from '../router';
import { thumbnailsSettled } from '../board/persistence';
import Avatar from '../components/Avatar';
import { IconLogout, IconPlus, IconTrash } from '../components/Icons';
import InlineEdit from '../components/InlineEdit';
import AccountSettings from '../components/AccountSettings';
import AdminBadge from '../components/AdminBadge';
import './dashboard.css';

export default function Dashboard({ profile }: { profile: Profile }) {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [shared, setShared] = useState<Board[]>([]);
  const [error, setError] = useState('');
  const [settings, setSettings] = useState(false);

  const online = useOnline();
  const [offlineBoards, setOfflineBoards] = useState<Set<string> | null>(null); // boards opened on this device

  const load = useCallback(async () => {
    // Show the copy saved on this device straight away (instant, and works offline)…
    const cached = await cachedDashboard(profile.id);
    if (cached) { setProjects((p) => p ?? cached.projects); setShared((s) => (s.length ? s : cached.shared)); }
    // …then refresh from the server.
    try {
      await thumbnailsSettled(); // so a board you just left shows its latest preview
      const [p, s] = await Promise.all([listProjects(profile.id), listSharedBoards(profile.id)]);
      setProjects(p); setShared(s); setError('');
      cacheDashboard(profile.id, p, s);
    } catch (e) {
      if (!isNetworkError(e)) setError(errMsg(e));
      else if (!cached) { setProjects([]); setError("You're offline, and this device doesn't have a saved copy of your boards yet."); }
    }
  }, [profile.id]);
  useEffect(() => { load(); }, [load, online]); // reload when the connection comes back
  useEffect(() => {
    if (online) { setOfflineBoards(null); return; }
    localBoardIds().then(setOfflineBoards);
  }, [online]);

  const run = (fn: () => Promise<unknown>) => async () => {
    setError('');
    try { await fn(); await load(); } catch (e) { setError(errMsg(e)); }
  };

  async function newBoard(projectId: string) {
    setError('');
    try { const b = await createBoard(projectId); navigate(`/b/${b.id}`); } catch (e) { setError(errMsg(e)); }
  }

  return (
    <div className="dash">
      <header className="dash-head">
        <div className="brand"><img src="/mark.svg" alt="" />Scribblr</div>
        <div className="dash-user">
          <button className="user-btn" title="Account settings" onClick={() => setSettings(true)}>
            <Avatar name={profile.display_name} color={profile.color} admin={profile.is_admin} />
            <span>{profile.display_name}</span>
            {profile.is_admin && <AdminBadge />}
          </button>
          <button className="icon-btn" title="Sign out" onClick={() => supabase.auth.signOut()}><IconLogout /></button>
        </div>
      </header>

      <main className="dash-main">
        <div className="dash-title">
          <h1>Projects</h1>
          <button className="btn" onClick={run(() => createProject())} disabled={!online} title={online ? undefined : 'Needs internet'}><IconPlus size={16} /> New project</button>
        </div>
        {!online && (
          <div className="offline-note">
            <WifiOff size={16} /> You're offline. Showing what's saved on this device: personal boards can be edited and
            will sync later; shared boards are view-only until you reconnect.
          </div>
        )}
        {error && <div className="error dash-error">{error}</div>}
        {projects === null && <p className="muted">Loading…</p>}
        {projects?.length === 0 && (
          <div className="empty panel">
            <p>No projects yet. Create one to start your first whiteboard.</p>
          </div>
        )}

        {projects?.map((p) => (
          <section key={p.id} className="proj">
            <div className="proj-head">
              <InlineEdit className="proj-name" value={p.name} disabled={!online} onSave={(v) => run(() => renameProject(p.id, v))()} />
              <span className="muted">{p.boards.length} board{p.boards.length === 1 ? '' : 's'}</span>
              <button
                className="icon-btn small" title="Delete project" disabled={!online}
                onClick={() => confirm(`Delete project "${p.name}" and all its boards?`) && run(() => deleteProject(p.id))()}
              ><IconTrash size={16} /></button>
            </div>
            <SortableBoards
              project={p}
              onDelete={(b) => confirm(`Delete board "${b.title}"?`) && run(() => deleteBoard(b.id))()}
              onNew={() => newBoard(p.id)}
              onError={setError}
              online={online}
              available={offlineBoards}
            />
          </section>
        ))}

        {shared.length > 0 && (
          <section className="proj">
            <div className="proj-head"><h2 className="proj-name static">Shared with me</h2></div>
            <div className="board-grid">
              {shared.map((b) => (
                <BoardCard key={b.id} board={b} online={online} available={!offlineBoards || offlineBoards.has(b.id)}
                  onDelete={() => confirm(`Leave board "${b.title}"?`) && run(() => leaveBoard(b.id, profile.id))()} deleteLabel="Leave board" />
              ))}
            </div>
          </section>
        )}
      </main>
      {settings && <AccountSettings profile={profile} onClose={() => setSettings(false)} />}
    </div>
  );
}

/** A project's boards; drag a card onto another to reorder. The new order is saved for the project. */
function SortableBoards({ project, onDelete, onNew, onError, online, available }: {
  project: Project; onDelete: (b: Board) => void; onNew: () => void; onError: (m: string) => void;
  online: boolean; available: Set<string> | null;
}) {
  const [order, setOrder] = useState<Board[]>(project.boards);
  const [dragId, setDragId] = useState<string | null>(null);
  const startOrder = useRef<Board[]>(project.boards);
  useEffect(() => { setOrder(project.boards); }, [project.boards]);

  const moveTo = (targetId: string) => {
    if (!dragId || dragId === targetId) return;
    setOrder((list) => {
      const from = list.findIndex((b) => b.id === dragId), to = list.findIndex((b) => b.id === targetId);
      if (from < 0 || to < 0) return list;
      const next = [...list];
      next.splice(to, 0, next.splice(from, 1)[0]);
      return next;
    });
  };

  async function finish() {
    const before = startOrder.current;
    setDragId(null);
    if (order.map((b) => b.id).join() === before.map((b) => b.id).join()) return;
    try {
      await reorderBoards(project.id, order.map((b) => b.id));
    } catch (e) {
      setOrder(before);
      onError(errMsg(e));
    }
  }

  return (
    <div className="board-grid">
      {order.map((b) => (
        <BoardCard
          key={b.id} board={b} onDelete={() => onDelete(b)} online={online} available={!available || available.has(b.id)}
          dragging={dragId === b.id}
          drag={{
            draggable: online && order.length > 1,
            onDragStart: (e) => {
              startOrder.current = order;
              setDragId(b.id);
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', b.id);
            },
            onDragEnter: () => moveTo(b.id),
            onDragOver: (e) => { if (dragId) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; } },
            onDrop: (e) => e.preventDefault(),
            onDragEnd: finish,
          }}
        />
      ))}
      <button className="board-card new" onClick={onNew} disabled={!online} title={online ? undefined : 'Needs internet'}>
        <IconPlus /> New board
      </button>
    </div>
  );
}

const thumbStyle = (src: string) => ({
  backgroundImage: `url("${src}"), radial-gradient(#d4d4de 1px, transparent 1px)`,
  backgroundSize: 'contain, 14px 14px',
  backgroundRepeat: 'no-repeat, repeat',
  backgroundPosition: 'center, 0 0',
});

function BoardCard({ board, onDelete, deleteLabel = 'Delete board', drag, dragging = false, online = true, available = true }: {
  board: Board; onDelete: () => void; deleteLabel?: string; drag?: HTMLAttributes<HTMLDivElement>; dragging?: boolean;
  online?: boolean; available?: boolean;
}) {
  return (
    <div
      className={`board-card${dragging ? ' dragging' : ''}${available ? '' : ' unavailable'}`}
      title={available ? undefined : "Not saved on this device yet: open it once while online to use it offline"}
      onClick={() => available && navigate(`/b/${board.id}`)} {...drag}
    >
      <div className="thumb" style={board.thumbnail ? thumbStyle(board.thumbnail) : undefined} />
      <div className="board-meta">
        <div className="board-title">{board.title}</div>
        <div className="muted small">Edited {timeAgo(board.updated_at)}{board.locked ? ' · locked' : ''}</div>
      </div>
      <button className="icon-btn small del" title={deleteLabel} disabled={!online} onClick={(e) => { e.stopPropagation(); onDelete(); }}>
        <IconTrash size={16} />
      </button>
    </div>
  );
}
