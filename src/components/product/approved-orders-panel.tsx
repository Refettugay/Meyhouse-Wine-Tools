"use client";

// Approved orders + Order history tabs (2026-11-03, ORDER_CART_FLOW).
// Layout: one card per vendor (A→Z), inside one block per store (fixed store
// order), lines "2cs Isabey Sauvignon Blanc". Copy puts the plain text on the
// clipboard; Ordered writes the vendor's lines into the 8-week history.
// Edit (2026-12-01): change amounts / units, remove or add lines; Done saves
// them to the approved list and to the 8-week history of lines already Ordered.

import { useMemo, useState } from "react";
import { Check, Copy, RotateCcw, Eye, EyeOff, Pencil, Plus, Minus, X } from "lucide-react";
import {
  clearApproved, markVendorOrdered, restoreApproved, saveVendorEdits, undoVendorOrdered, type VendorEdits,
} from "@/lib/actions/approved-orders";
import {
  approvedLineText, groupApproved, shortStore, vendorCopyText,
  type ApprovedLineDTO, type ApprovedOrderDTO, type Cart86DTO, type CartLineDTO, type CartRequestDTO,
} from "@/lib/order-cart-types";

type Approved = { active: ApprovedOrderDTO | null; history: ApprovedOrderDTO[] };
type Fresh = { approved?: Approved; cart?: { lines: CartLineDTO[]; requests: CartRequestDTO[]; eightySix?: Cart86DTO[] }; error?: string };
const STORE_TZ = "America/Los_Angeles";

function when(iso: string) {
  return new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: STORE_TZ });
}
function timeOnly(iso: string) {
  return new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: STORE_TZ });
}

// Clipboard that also works on iPad/iPhone and on non-secure pages.
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "0";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length); // iOS
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function vendorState(lines: ApprovedLineDTO[]) {
  const ordered = lines.filter((l) => l.orderedEventId).length;
  return ordered === 0 ? "none" : ordered === lines.length ? "all" : "some";
}

type DraftLine = {
  key: string;
  id: string | null; // null = added in this edit
  ingredientId: string | null;
  name: string;
  qty: number;
  unit: "case" | "bottle";
  origQty: number | null;
  origUnit: "case" | "bottle" | null;
  ordered: boolean;
  transferFor: string | null;
};
type DraftStore = { locationId: string; lines: DraftLine[] };

function toDraft(stores: { locationId: string; lines: ApprovedLineDTO[] }[]): DraftStore[] {
  return stores.map((s) => ({
    locationId: s.locationId,
    lines: s.lines.map((l) => ({
      key: l.id, id: l.id, ingredientId: null, name: l.name, qty: l.qty, unit: l.unit,
      origQty: l.qty, origUnit: l.unit, ordered: !!l.orderedEventId, transferFor: l.transferForLocationId,
    })),
  }));
}

function draftToEdits(orig: { locationId: string; lines: ApprovedLineDTO[] }[], draft: DraftStore[]): VendorEdits {
  const kept = new Set(draft.flatMap((s) => s.lines.filter((l) => l.id).map((l) => l.id!)));
  return {
    removes: orig.flatMap((s) => s.lines.map((l) => l.id)).filter((id) => !kept.has(id)),
    updates: draft.flatMap((s) => s.lines)
      .filter((l) => l.id && (l.qty !== l.origQty || l.unit !== l.origUnit))
      .map((l) => ({ id: l.id!, qty: l.qty, unit: l.unit })),
    adds: draft.flatMap((s) =>
      s.lines.filter((l) => !l.id && l.ingredientId).map((l) => ({ locationId: s.locationId, ingredientId: l.ingredientId!, qty: l.qty, unit: l.unit })),
    ),
  };
}

// Product list the page already has (Product Hub), for "+ Add item".
export type CatalogItem = { id: string; name: string; vendor: string | null; locationIds: string[]; unit: "case" | "bottle" };

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

// Instant search, no server trip. Every word typed must appear in the name.
// This store's inventory first, then this vendor, then word-start matches.
function searchCatalog(catalog: CatalogItem[], q: string, locationId: string, vendor: string) {
  const words = norm(q).split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.join("").length < 2) return [];
  const v = norm(vendor);
  return catalog
    .map((c) => {
      const n = norm(c.name);
      if (!words.every((w) => n.includes(w))) return null;
      const inStore = c.locationIds.includes(locationId);
      const sameVendor = !!c.vendor && norm(c.vendor) === v;
      const wordStart = words.every((w) => n.startsWith(w) || n.includes(" " + w));
      return { c, inStore, score: (inStore ? 4 : 0) + (sameVendor ? 2 : 0) + (wordStart ? 1 : 0) };
    })
    .filter((x): x is { c: CatalogItem; inStore: boolean; score: number } => x !== null)
    .sort((a, b) => b.score - a.score || a.c.name.localeCompare(b.c.name))
    .slice(0, 12);
}

// "+ Add item": type → products from the list appear right away.
function AddItemSearch({
  vendor, locationId, catalog, storeName, onPick,
}: {
  vendor: string;
  locationId: string;
  catalog: CatalogItem[];
  storeName: (id: string) => string;
  onPick: (it: CatalogItem) => void;
}) {
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const res = useMemo(() => searchCatalog(catalog, q, locationId, vendor), [catalog, q, locationId, vendor]);
  const pick = (it: CatalogItem) => { onPick(it); setQ(""); setActive(0); };
  return (
    <div className="relative mt-1.5">
      <div className="flex items-center gap-1.5 rounded-lg border border-dashed border-[var(--line)] bg-white px-2 focus-within:border-[var(--brand-olive)] focus-within:border-solid">
        <Plus className="w-3.5 h-3.5 text-[var(--ink-muted)] shrink-0" />
        <input
          value={q}
          onChange={(e) => { setQ(e.target.value); setActive(0); }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, res.length - 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
            else if (e.key === "Enter" && res[active]) { e.preventDefault(); pick(res[active].c); }
            else if (e.key === "Escape") setQ("");
          }}
          placeholder="Add item — type a product name"
          spellCheck={false}
          autoComplete="off"
          className="w-full py-1.5 text-sm bg-transparent focus:outline-none"
        />
      </div>
      {res.length > 0 && (
        <ul className="absolute z-30 left-0 right-0 mt-1 max-h-72 overflow-auto rounded-lg border border-[var(--line)] bg-white shadow-lg">
          {res.map((r, i) => (
            <li key={r.c.id}>
              <button
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(r.c)}
                onMouseEnter={() => setActive(i)}
                className={`w-full text-left px-2.5 py-1.5 text-sm flex items-baseline justify-between gap-2 ${i === active ? "bg-[var(--brand-cream)]" : ""}`}
              >
                <span className="text-[var(--brand-brown)]">{r.c.name}</span>
                <span className="text-[10px] text-[var(--ink-muted)] shrink-0">
                  {[r.c.vendor && r.c.vendor !== vendor ? r.c.vendor : null, r.inStore ? null : `not in ${storeName(locationId)}`].filter(Boolean).join(" · ")}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {q.trim().length >= 2 && res.length === 0 && (
        <div className="mt-1 text-[11px] text-[var(--ink-muted)]">No product found. Add it in the Product Hub first.</div>
      )}
    </div>
  );
}

function VendorCard({
  vendor, stores, events, storeName, readOnly, busy, onOrdered, onUndo, onSave, catalog = [],
}: {
  vendor: string;
  stores: { locationId: string; lines: ApprovedLineDTO[] }[];
  events: ApprovedOrderDTO["events"];
  storeName: (id: string) => string;
  readOnly: boolean;
  busy: boolean;
  onOrdered?: () => void;
  onUndo?: () => void;
  onSave?: (edits: VendorEdits) => Promise<boolean>;
  catalog?: CatalogItem[];
}) {
  const [copied, setCopied] = useState<"ok" | "fail" | null>(null);
  const [draft, setDraft] = useState<DraftStore[] | null>(null);
  const [saving, setSaving] = useState(false);
  const all = stores.flatMap((s) => s.lines);
  const state = vendorState(all);
  const lastEvent = [...events].filter((e) => e.vendorName === vendor).sort((a, b) => b.orderedAt.localeCompare(a.orderedAt))[0];
  const newCount = all.filter((l) => !l.orderedEventId).length;
  const green = state === "all";
  const editing = draft !== null;

  async function copy() {
    // Partly ordered: copy only the lines not ordered yet (the ones to email now).
    const src = !readOnly && state === "some"
      ? stores.map((s) => ({ ...s, lines: s.lines.filter((l) => !l.orderedEventId) })).filter((s) => s.lines.length > 0)
      : stores;
    const ok = await copyText(vendorCopyText({ vendor, stores: src }, storeName));
    setCopied(ok ? "ok" : "fail");
    setTimeout(() => setCopied(null), 1800);
  }

  function patch(si: number, key: string, p: Partial<DraftLine> | null) {
    setDraft((d) =>
      d && d.map((s, i) =>
        i !== si ? s : { ...s, lines: p === null ? s.lines.filter((l) => l.key !== key) : s.lines.map((l) => (l.key === key ? { ...l, ...p } : l)) },
      ),
    );
  }
  function addLine(si: number, it: CatalogItem) {
    setDraft((d) =>
      d && d.map((s, i) =>
        i !== si ? s : {
          ...s,
          lines: [...s.lines, {
            key: `new-${it.id}-${Date.now()}`, id: null, ingredientId: it.id, name: it.name, qty: 1, unit: it.unit,
            origQty: null, origUnit: null, ordered: false, transferFor: null,
          }],
        },
      ),
    );
  }
  async function done() {
    if (!draft || !onSave) return;
    const edits = draftToEdits(stores, draft);
    if (edits.updates.length + edits.removes.length + edits.adds.length === 0) { setDraft(null); return; }
    if (edits.removes.length > 0 && draft.every((s) => s.lines.length === 0)
      && !confirm(`Remove every line from ${vendor}? The card will disappear.`)) return;
    setSaving(true);
    const ok = await onSave(edits);
    setSaving(false);
    if (ok) setDraft(null);
  }

  return (
    <div
      className={`rounded-xl border p-3 ${
        editing ? "bg-white border-[var(--brand-olive)] ring-2 ring-[var(--brand-olive)]/15"
          : green ? "bg-[#F1F5E8] border-[var(--brand-olive)]" : "bg-white border-[var(--line)]"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="font-bold text-[var(--brand-brown)] uppercase tracking-wide text-sm">{vendor}</div>
          {editing && <div className="text-[11px] text-[var(--ink-muted)]">Editing — Done saves and updates Order history</div>}
          {!editing && state === "all" && lastEvent && (
            <div className="text-[11px] text-[var(--brand-olive-hover)] font-medium flex items-center gap-1">
              <Check className="w-3 h-3" /> Ordered {timeOnly(lastEvent.orderedAt)} · added to history
            </div>
          )}
          {!editing && state === "some" && lastEvent && (
            <div className="text-[11px] text-[#8A6A00] font-medium">
              Ordered {timeOnly(lastEvent.orderedAt)} · {newCount} new line{newCount === 1 ? "" : "s"} not ordered yet
            </div>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
          {editing ? (
            <>
              <button
                onClick={() => setDraft(null)}
                disabled={saving}
                className="px-2.5 py-1.5 rounded-lg border border-[var(--line)] bg-white text-xs font-medium text-[var(--brand-brown)] hover:bg-[var(--brand-cream)] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={done}
                disabled={saving}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[var(--brand-olive)] text-white text-xs font-medium disabled:opacity-50"
              >
                <Check className="w-3.5 h-3.5" /> {saving ? "Saving…" : "Done"}
              </button>
            </>
          ) : (
            <>
              {!readOnly && onSave && (
                <button
                  onClick={() => setDraft(toDraft(stores))}
                  disabled={busy}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--line)] bg-white text-xs font-medium text-[var(--brand-brown)] hover:bg-[var(--brand-cream)] disabled:opacity-50"
                  aria-label={`Edit ${vendor} order`}
                >
                  <Pencil className="w-3.5 h-3.5" /> Edit
                </button>
              )}
              <button
                onClick={copy}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--line)] bg-white text-xs font-medium text-[var(--brand-brown)] hover:bg-[var(--brand-cream)]"
                aria-label={`Copy ${vendor} order`}
              >
                {copied === "ok" ? <Check className="w-3.5 h-3.5 text-[var(--brand-olive)]" /> : <Copy className="w-3.5 h-3.5" />}
                {copied === "ok" ? "Copied" : copied === "fail" ? "Copy failed" : "Copy"}
              </button>
              {!readOnly && state !== "all" && (
                <button
                  onClick={onOrdered}
                  disabled={busy}
                  className="px-2.5 py-1.5 rounded-lg bg-[var(--brand-olive)] text-white text-xs font-medium disabled:opacity-50"
                >
                  {busy ? "Saving…" : state === "some" ? `Ordered (${newCount} new)` : "Ordered"}
                </button>
              )}
              {!readOnly && state !== "none" && (
                <button
                  onClick={onUndo}
                  disabled={busy}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--line)] bg-white text-xs text-[var(--ink-muted)] disabled:opacity-50"
                  title="Undo Ordered — removes these lines from the 8-week history"
                >
                  <RotateCcw className="w-3 h-3" /> Undo
                </button>
              )}
              {readOnly && state === "all" && <span className="text-[11px] text-[var(--brand-olive-hover)] font-medium">Ordered</span>}
            </>
          )}
        </div>
      </div>

      {editing ? (
        <div className="mt-2">
          {draft!.map((s, si) => (
            <div key={s.locationId} className={si > 0 ? "mt-2 pt-2 border-t border-dashed border-[var(--line)]" : ""}>
              <div className="text-xs font-bold text-[var(--brand-olive-hover)]">{storeName(s.locationId)}</div>
              <div className="mt-1 space-y-1.5">
                {s.lines.map((l) => {
                  const changed = l.id === null ? "new" : l.qty !== l.origQty || l.unit !== l.origUnit ? "changed" : null;
                  return (
                    <div key={l.key} className="flex items-center gap-1.5">
                      <div className="flex items-center shrink-0">
                        <button
                          onClick={() => patch(si, l.key, { qty: Math.max(1, Math.round((l.qty - 1) * 100) / 100) })}
                          className="w-8 h-8 rounded-l-lg border border-[var(--line)] bg-white text-[var(--brand-brown)] hover:bg-[var(--brand-cream)]"
                          aria-label="Less"
                        >
                          <Minus className="w-3.5 h-3.5 mx-auto" />
                        </button>
                        <input
                          type="number"
                          inputMode="decimal"
                          min={0}
                          step={1}
                          value={l.qty}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            if (Number.isFinite(v) && v > 0) patch(si, l.key, { qty: Math.round(v * 100) / 100 });
                          }}
                          className="w-11 h-8 border-y border-[var(--line)] text-center text-sm font-semibold text-[var(--brand-brown)] focus:outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                          aria-label={`${l.name} amount`}
                        />
                        <button
                          onClick={() => patch(si, l.key, { qty: Math.round((l.qty + 1) * 100) / 100 })}
                          className="w-8 h-8 rounded-r-lg border border-[var(--line)] bg-white text-[var(--brand-brown)] hover:bg-[var(--brand-cream)]"
                          aria-label="More"
                        >
                          <Plus className="w-3.5 h-3.5 mx-auto" />
                        </button>
                      </div>
                      <select
                        value={l.unit}
                        onChange={(e) => patch(si, l.key, { unit: e.target.value === "case" ? "case" : "bottle" })}
                        className="h-8 rounded-lg border border-[var(--line)] bg-white px-1.5 text-sm text-[var(--brand-brown)] shrink-0"
                        aria-label={`${l.name} unit`}
                      >
                        <option value="case">cs</option>
                        <option value="bottle">btl</option>
                      </select>
                      <div className="min-w-0 flex-1 text-sm text-[var(--brand-brown)] leading-tight">
                        <span className="break-words">{l.name}</span>
                        {changed === "new" && <span className="ml-1.5 text-[10px] px-1 rounded bg-[#FFF8E1] text-[#8A6A00]">new</span>}
                        {changed === "changed" && (
                          <span className="ml-1.5 text-[10px] px-1 rounded bg-[#FFF8E1] text-[#8A6A00]">
                            was {approvedLineText({ qty: l.origQty!, unit: l.origUnit!, name: "" }).trim()}
                          </span>
                        )}
                        {l.ordered && <span className="ml-1.5 text-[10px] text-[var(--brand-olive-hover)]">ordered</span>}
                        {l.transferFor && <span className="ml-1.5 text-[10px] text-[#8A6A00]">for {storeName(l.transferFor)}</span>}
                      </div>
                      <button
                        onClick={() => patch(si, l.key, null)}
                        className="w-8 h-8 shrink-0 rounded-lg border border-[var(--line)] bg-white text-[var(--ink-muted)] hover:text-red-600 hover:border-red-200"
                        aria-label={`Remove ${l.name}`}
                        title="Remove"
                      >
                        <X className="w-3.5 h-3.5 mx-auto" />
                      </button>
                    </div>
                  );
                })}
                {s.lines.length === 0 && <div className="text-xs text-[var(--ink-muted)]">No lines for this store.</div>}
              </div>
              <AddItemSearch vendor={vendor} locationId={s.locationId} catalog={catalog} storeName={storeName} onPick={(it) => addLine(si, it)} />
            </div>
          ))}
        </div>
      ) : (
        <div className="mt-2">
          {stores.map((s, i) => (
            <div key={s.locationId} className={i > 0 ? "mt-2 pt-2 border-t border-dashed border-[var(--line)]" : ""}>
              <div className="text-xs font-bold text-[var(--brand-olive-hover)]">{storeName(s.locationId)}</div>
              <ul className="mt-0.5 space-y-0.5">
                {s.lines.map((l) => (
                  <li key={l.id} className="text-sm text-[var(--brand-brown)] flex items-baseline gap-2">
                    <span>{approvedLineText(l)}</span>
                    {l.transferForLocationId && <span className="text-[10px] text-[#8A6A00]">for {storeName(l.transferForLocationId)}</span>}
                    {!readOnly && state === "some" && !l.orderedEventId && (
                      <span className="text-[10px] px-1 rounded bg-[#FFF8E1] text-[#8A6A00]">new</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function useStoreHelpers(locations: { id: string; name: string }[]) {
  const storeOrder = useMemo(() => locations.map((l) => l.id), [locations]);
  const storeName = (id: string) => shortStore(locations.find((l) => l.id === id)?.name ?? "");
  return { storeOrder, storeName };
}

export function ApprovedOrdersPanel({
  approved, locations, onFresh, catalog = [],
}: {
  approved: Approved;
  locations: { id: string; name: string }[];
  onFresh: (f: Fresh) => void;
  catalog?: CatalogItem[];
}) {
  const { storeOrder, storeName } = useStoreHelpers(locations);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const a = approved.active;
  const groups = useMemo(() => (a ? groupApproved(a.lines, storeOrder) : []), [a, storeOrder]);

  async function run(key: string, fn: () => Promise<Fresh>): Promise<boolean> {
    setBusy(key);
    setError(null);
    let ok = false;
    try {
      const r = await fn();
      if (r.error) setError(r.error);
      else ok = true;
      onFresh(r);
    } catch {
      setError("Couldn't save — check the connection and try again.");
    }
    setBusy(null);
    return ok;
  }

  if (!a || a.lines.length === 0) {
    return (
      <div className="py-12 text-center text-sm text-[var(--ink-muted)]">
        Nothing approved yet. Approve the Order Cart to see vendors here.
      </div>
    );
  }
  const done = groups.filter((g) => vendorState(g.lines) === "all").length;

  return (
    <div className="py-2">
      <div className="flex items-center justify-between gap-2 flex-wrap mb-3">
        <div className="text-sm text-[var(--brand-brown)]">
          Approved by <span className="font-semibold">{a.approvedByName || "—"}</span> · {when(a.approvedAt)} ·{" "}
          <span className={done === groups.length ? "text-[var(--brand-olive-hover)] font-semibold" : "font-semibold"}>
            {done} of {groups.length} vendors ordered
          </span>
        </div>
        <button
          onClick={() => run("clear", () => clearApproved(a.id))}
          disabled={!!busy}
          className="px-3 py-1.5 rounded-lg border border-[var(--line)] bg-white text-xs font-medium text-[var(--brand-brown)] hover:bg-[var(--brand-cream)] disabled:opacity-50"
          title="Moves this list to Order history (you can restore it there)"
        >
          {busy === "clear" ? "Clearing…" : "Clear all"}
        </button>
      </div>
      {error && <div className="mb-2 rounded-lg px-3 py-2 text-xs bg-red-50 border border-red-200 text-red-700">{error}</div>}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {groups.map((g) => (
          <VendorCard
            key={g.vendor}
            vendor={g.vendor}
            stores={g.stores}
            events={a.events}
            storeName={storeName}
            readOnly={false}
            busy={busy === g.vendor}
            onOrdered={() => run(g.vendor, () => markVendorOrdered(a.id, g.vendor))}
            onUndo={() => run(g.vendor, () => undoVendorOrdered(a.id, g.vendor))}
            onSave={(edits) => run(g.vendor, () => saveVendorEdits(a.id, g.vendor, edits))}
            catalog={catalog}
          />
        ))}
      </div>
    </div>
  );
}

export function OrderHistoryPanel({
  approved, locations, onFresh, onRestored,
}: {
  approved: Approved;
  locations: { id: string; name: string }[];
  onFresh: (f: Fresh) => void;
  onRestored: () => void;
}) {
  const { storeOrder, storeName } = useStoreHelpers(locations);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function restore(id: string) {
    setBusy(id);
    setError(null);
    try {
      let r = await restoreApproved(id, false);
      if ("needsConfirm" in r && r.needsConfirm) {
        if (!confirm("Approved orders isn't empty.\n\nReplace it? The current list moves to Order history.")) { setBusy(null); return; }
        r = await restoreApproved(id, true);
      }
      const f = r as Fresh;
      if (f.error) setError(f.error);
      onFresh(f);
      if (!f.error) onRestored();
    } catch {
      setError("Couldn't restore — check the connection and try again.");
    }
    setBusy(null);
  }

  if (approved.history.length === 0) {
    return <div className="py-12 text-center text-sm text-[var(--ink-muted)]">No past orders yet. Clear all on Approved orders moves a list here (last 8 kept).</div>;
  }

  return (
    <div className="py-2 space-y-2">
      {error && <div className="rounded-lg px-3 py-2 text-xs bg-red-50 border border-red-200 text-red-700">{error}</div>}
      {approved.history.map((h) => {
        const groups = groupApproved(h.lines, storeOrder);
        const done = groups.filter((g) => vendorState(g.lines) === "all").length;
        const allDone = groups.length > 0 && done === groups.length;
        const stores = storeOrder.filter((id) => h.lines.some((l) => l.locationId === id)).map(storeName);
        const isOpen = open === h.id;
        return (
          <div key={h.id} className="rounded-xl border border-[var(--line)] bg-white">
            <div className="p-3 flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 flex-wrap text-sm text-[var(--brand-brown)]">
                <span className="font-semibold">{when(h.firstApprovedAt)}</span>
                <span className={`text-[11px] px-2 py-0.5 rounded-full font-medium ${allDone ? "bg-[#F1F5E8] text-[var(--brand-olive-hover)] border border-[var(--brand-olive)]" : "bg-[#FFF8E1] text-[#8A6A00] border border-[#F0D58A]"}`}>
                  {done} of {groups.length} ordered
                </span>
                <span className="text-xs text-[var(--ink-muted)]">
                  {stores.join(", ")} · {groups.length} vendor{groups.length === 1 ? "" : "s"} · {h.lines.length} item{h.lines.length === 1 ? "" : "s"}
                  {h.clearedAt ? ` · cleared ${when(h.clearedAt)}` : ""}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button onClick={() => setOpen(isOpen ? null : h.id)} className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--line)] text-xs font-medium text-[var(--brand-brown)] hover:bg-[var(--brand-cream)]">
                  {isOpen ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />} {isOpen ? "Hide" : "View"}
                </button>
                <button onClick={() => restore(h.id)} disabled={!!busy} className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[var(--brand-olive)] text-white text-xs font-medium disabled:opacity-50">
                  <RotateCcw className="w-3.5 h-3.5" /> {busy === h.id ? "Restoring…" : "Restore"}
                </button>
              </div>
            </div>
            {isOpen && (
              <div className="px-3 pb-3 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {groups.map((g) => (
                  <VendorCard key={g.vendor} vendor={g.vendor} stores={g.stores} events={h.events} storeName={storeName} readOnly busy={false} />
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
