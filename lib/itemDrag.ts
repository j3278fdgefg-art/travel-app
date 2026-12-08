import { useEffect, useRef, useState } from 'react';
import type { ItineraryDay, ItineraryItem } from '../types';

// 行程拖拉（僅 Web）：手機長按、電腦按住拖動。
// 拖到上方日期按鈕 = 換到那天、時間不變；拖到時間軸上 = 依手指位置即時換算時間。

export type DragMode = 'list' | 'tab' | 'none';
export interface DragView {
  itemId: string;
  mode: DragMode;
  dayId: string | null;
  time: string;
}

const LONG_PRESS_MS = 450;
const TOUCH_SLOP = 8;
const MOUSE_SLOP = 6;
const EDGE = 70;
const HOVER_SWITCH_MS = 600;
const MIN_PER_PX = 1;
const DAY_END = 23 * 60 + 55;

export const toMin = (t?: string | null): number | null => {
  const m = /^(\d{1,2}):(\d{2})/.exec(t || '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
export const fromMin = (m: number) =>
  `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

const round5 = (m: number) => Math.round(m / 5) * 5;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// nbs：同一天其他行程卡片的「垂直中心位置 c」與「時間 m（分鐘）」，依 c 排序。
// 手指在兩張卡片之間 → 依比例取兩者之間的時間；在第一張之上 / 最後一張之下 → 每 1px 往前 / 往後 1 分鐘。
export function interpolateTime(y: number, nbs: Array<{ c: number; m: number }>, fallback: number): number {
  if (!nbs.length) return fallback;
  const first = nbs[0];
  const last = nbs[nbs.length - 1];
  if (y <= first.c) return clamp(round5(first.m - (first.c - y) * MIN_PER_PX), 0, first.m);
  if (y >= last.c) return clamp(round5(last.m + (y - last.c) * MIN_PER_PX), last.m, Math.max(last.m, DAY_END));
  for (let i = 0; i < nbs.length - 1; i++) {
    const a = nbs[i];
    const b = nbs[i + 1];
    if (y >= a.c && y <= b.c) {
      const f = b.c === a.c ? 0 : (y - a.c) / (b.c - a.c);
      return clamp(round5(a.m + f * (b.m - a.m)), Math.min(a.m, b.m), Math.max(a.m, b.m));
    }
  }
  return fallback;
}

// 拖曳中的浮動卡片放在手指左上方，避免被手指擋住
export function ghostPosition(x: number, y: number) {
  const maxX = typeof window !== 'undefined' ? window.innerWidth - 270 : x;
  return { left: Math.max(4, Math.min(x - 36, maxX)), top: Math.max(4, y - 78) };
}

interface Options {
  enabled: boolean;
  getTimeline: () => HTMLElement | null;
  getDayStrip: () => HTMLElement | null;
  getState: () => { days: ItineraryDay[]; items: ItineraryItem[]; selectedDay: number };
  onHoverDay: (dayIndex: number) => void;
  onDrop: (itemId: string, dayId: string, time: string) => void;
}

export function useItemDrag(options: Options) {
  const [drag, setDrag] = useState<DragView | null>(null);
  const ghostRef = useRef<HTMLDivElement | null>(null);
  const lineRef = useRef<HTMLDivElement | null>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const justDraggedRef = useRef(false);
  const optsRef = useRef(options);
  optsRef.current = options;

  useEffect(() => {
    if (!options.enabled || typeof document === 'undefined') return;

    let pending: { itemId: string; x: number; y: number; mouse: boolean; timer?: ReturnType<typeof setTimeout> } | null = null;
    let active: { itemId: string } | null = null;
    let view: DragView | null = null;
    let raf = 0;
    let hoverDayId: string | null = null;
    let hoverTimer: ReturnType<typeof setTimeout> | undefined;
    let savedUserSelect = '';

    const positionOverlays = (lineY: number | null, rect: DOMRect | null) => {
      const { x, y } = pointer.current;
      const g = ghostRef.current;
      if (g) {
        const p = ghostPosition(x, y);
        g.style.transform = `translate(${p.left}px, ${p.top}px)`;
      }
      const l = lineRef.current;
      if (l) {
        if (lineY != null && rect) {
          l.style.display = 'flex';
          l.style.top = `${lineY}px`;
          l.style.left = `${rect.left + 8}px`;
          l.style.width = `${rect.width - 16}px`;
        } else {
          l.style.display = 'none';
        }
      }
    };

    const clearHover = () => {
      clearTimeout(hoverTimer);
      hoverDayId = null;
    };

    const compute = () => {
      if (!active) return;
      const o = optsRef.current;
      const { days, items, selectedDay } = o.getState();
      const it = items.find((i) => i.id === active!.itemId);
      if (!it) return;
      const { x, y } = pointer.current;
      let mode: DragMode = 'none';
      let dayId: string | null = null;
      let time = it.time;
      let lineY: number | null = null;
      let rect: DOMRect | null = null;

      const hit = document.elementFromPoint(x, y);
      const tab = hit?.closest?.('[data-drop-day]') as HTMLElement | null;
      if (tab) {
        mode = 'tab';
        dayId = tab.getAttribute('data-drop-day');
        const idx = days.findIndex((d) => d.id === dayId);
        if (idx >= 0 && idx !== selectedDay) {
          if (hoverDayId !== dayId) {
            clearTimeout(hoverTimer);
            hoverDayId = dayId;
            hoverTimer = setTimeout(() => optsRef.current.onHoverDay(idx), HOVER_SWITCH_MS);
          }
        } else {
          clearHover();
        }
      } else {
        clearHover();
        const sc = o.getTimeline();
        if (sc) {
          rect = sc.getBoundingClientRect();
          if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
            mode = 'list';
            dayId = days[selectedDay]?.id ?? null;
            lineY = y;
            // 手指還停在卡片原本的位置上 → 維持原時間（長按後沒移動就放開，不會被改到）
            const own = sc.querySelector<HTMLElement>(`[data-drag-item="${it.id}"]`)?.getBoundingClientRect();
            const overOwn = dayId === it.day_id && !!own && y >= own.top && y <= own.bottom;
            const nbs = overOwn ? [] : Array.from(sc.querySelectorAll<HTMLElement>('[data-drag-item]'))
              .filter((el) => el.getAttribute('data-drag-item') !== it.id)
              .map((el) => {
                const r = el.getBoundingClientRect();
                const other = items.find((i) => i.id === el.getAttribute('data-drag-item'));
                return { c: r.top + r.height / 2, m: toMin(other?.time) };
              })
              .filter((n): n is { c: number; m: number } => n.m != null)
              .sort((a, b) => a.c - b.c);
            if (!overOwn) time = fromMin(interpolateTime(y, nbs, toMin(it.time) ?? 9 * 60));
          }
        }
      }
      if (!dayId) mode = 'none';
      if (mode === 'none') time = it.time;

      positionOverlays(lineY, rect);
      if (!view || view.mode !== mode || view.dayId !== dayId || view.time !== time) {
        view = { itemId: it.id, mode, dayId, time };
        setDrag(view);
      }
    };

    const tick = () => {
      if (!active) return;
      const o = optsRef.current;
      const { x, y } = pointer.current;
      const sc = o.getTimeline();
      if (sc) {
        const r = sc.getBoundingClientRect();
        if (x >= r.left && x <= r.right) {
          if (y >= r.top && y < r.top + EDGE) sc.scrollTop -= Math.ceil((r.top + EDGE - y) / 5);
          else if (y > r.bottom - EDGE && y <= r.bottom) sc.scrollTop += Math.ceil((y - (r.bottom - EDGE)) / 5);
        }
      }
      const ds = o.getDayStrip();
      if (ds) {
        const r = ds.getBoundingClientRect();
        if (y >= r.top && y <= r.bottom) {
          if (x < r.left + 40) ds.scrollLeft -= 8;
          else if (x > r.right - 40) ds.scrollLeft += 8;
        }
      }
      compute();
      raf = requestAnimationFrame(tick);
    };

    const activate = (itemId: string) => {
      active = { itemId };
      view = null;
      savedUserSelect = document.body.style.userSelect;
      document.body.style.userSelect = 'none';
      try { (navigator as any).vibrate?.(15); } catch {}
      compute();
      raf = requestAnimationFrame(tick);
    };

    const finish = (commit: boolean) => {
      if (!active) return;
      cancelAnimationFrame(raf);
      clearHover();
      const v = view;
      active = null;
      view = null;
      document.body.style.userSelect = savedUserSelect;
      setDrag(null);
      justDraggedRef.current = true;
      setTimeout(() => { justDraggedRef.current = false; }, 400);
      if (commit && v && v.mode !== 'none' && v.dayId) optsRef.current.onDrop(v.itemId, v.dayId, v.time);
    };

    const cancelPending = () => {
      if (pending?.timer) clearTimeout(pending.timer);
      pending = null;
    };

    const itemIdFrom = (target: EventTarget | null) =>
      (target as Element | null)?.closest?.('[data-drag-item]')?.getAttribute('data-drag-item') ?? null;

    // 觸控事件一律送給「一開始按住的元素」；拖到別天時那張卡片會從畫面移除，
    // 事件就不會再冒泡到 document，所以直接把監聽掛在那個元素上。
    let touchEl: EventTarget | null = null;
    const detachTouch = () => {
      if (!touchEl) return;
      touchEl.removeEventListener('touchmove', onTouchMove as EventListener);
      touchEl.removeEventListener('touchend', onTouchEnd as EventListener);
      touchEl.removeEventListener('touchcancel', onTouchEnd as EventListener);
      touchEl = null;
    };

    const onTouchStart = (e: TouchEvent) => {
      if (active) return;
      cancelPending();
      detachTouch();
      if (e.touches.length !== 1) return;
      const itemId = itemIdFrom(e.target);
      if (!itemId || !e.target) return;
      touchEl = e.target;
      touchEl.addEventListener('touchmove', onTouchMove as EventListener, { passive: false });
      touchEl.addEventListener('touchend', onTouchEnd as EventListener, { passive: false });
      touchEl.addEventListener('touchcancel', onTouchEnd as EventListener, { passive: false });
      const t = e.touches[0];
      pointer.current = { x: t.clientX, y: t.clientY };
      const p: NonNullable<typeof pending> = { itemId, x: t.clientX, y: t.clientY, mouse: false };
      p.timer = setTimeout(() => {
        if (pending === p) {
          pending = null;
          activate(p.itemId);
        }
      }, LONG_PRESS_MS);
      pending = p;
    };

    const onTouchMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!t) return;
      if (active) {
        e.preventDefault();
        pointer.current = { x: t.clientX, y: t.clientY };
        return;
      }
      if (pending && !pending.mouse) {
        if (Math.hypot(t.clientX - pending.x, t.clientY - pending.y) > TOUCH_SLOP) cancelPending();
        else pointer.current = { x: t.clientX, y: t.clientY };
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      detachTouch();
      if (active) {
        if (e.cancelable) e.preventDefault();
        finish(e.type === 'touchend');
        return;
      }
      cancelPending();
    };

    const onMouseDown = (e: MouseEvent) => {
      if (active || e.button !== 0) return;
      const itemId = itemIdFrom(e.target);
      if (itemId) pending = { itemId, x: e.clientX, y: e.clientY, mouse: true };
    };

    const onMouseMove = (e: MouseEvent) => {
      if (active) {
        pointer.current = { x: e.clientX, y: e.clientY };
        return;
      }
      if (pending?.mouse && Math.hypot(e.clientX - pending.x, e.clientY - pending.y) > MOUSE_SLOP) {
        const id = pending.itemId;
        pending = null;
        pointer.current = { x: e.clientX, y: e.clientY };
        activate(id);
      }
    };

    const onMouseUp = () => {
      if (active) finish(true);
      if (pending?.mouse) pending = null;
    };

    // 拖完放開時，不要觸發卡片的點擊（展開/收合）
    const onClickCapture = (e: MouseEvent) => {
      if (justDraggedRef.current) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const onContextMenu = (e: Event) => {
      if (active || pending) e.preventDefault();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') finish(false);
    };
    const onBlur = () => finish(false);

    document.addEventListener('touchstart', onTouchStart, { passive: true });
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    document.addEventListener('click', onClickCapture, true);
    document.addEventListener('contextmenu', onContextMenu);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('touchstart', onTouchStart);
      detachTouch();
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      document.removeEventListener('click', onClickCapture, true);
      document.removeEventListener('contextmenu', onContextMenu);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', onBlur);
      cancelPending();
      finish(false);
    };
  }, [options.enabled]);

  return { drag, ghostRef, lineRef, pointer, justDraggedRef };
}
