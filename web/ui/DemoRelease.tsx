// "Release on mainnet": the public demo escrow, already created, funded and marked paid. Pressing the button signs
// `release` in this page with the public demo seller key and broadcasts it; `?demo=dry` signs and sends nothing.
// The escrow's state is read from the chain, so a release by an earlier visitor shows as such. A pool of demo escrows
// waits (decision 0021): the card offers the first still at `paid`, and after a release points to the next one. When
// none waits, the pool's list file says when the host's cron runs next (the card adds the minutes a staging takes),
// that the pool waits for its wallet to be restocked, or that it is closed.
// An escrow at `paid` whose network fee the demo seller can no longer pay is not offered (decision 0037).
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLang } from '../i18n.js';
import { config, explorerLink } from '../data/config.js';
import { demo, lastTx, offer, release, type DemoTarget, type Offer } from '../demo/run.js';
import { fetchPool, poolNext, type PoolInfo } from '../demo/pick.js';
import { announceRelease } from '../demo/events.js';
import { fetchClosedReason, poolLineKey } from '../data/pool-reason.js';
import type { DemoStatus, Released } from '../../src/demo/escrow.js';

type View =
  | { kind: 'loading' } | { kind: 'none' } | { kind: 'error' }
  | { kind: 'status'; target: DemoTarget; status: DemoStatus; payable: boolean; last?: string | undefined; pool?: PoolInfo | undefined }
  | { kind: 'working'; target: DemoTarget }
  | { kind: 'done'; target: DemoTarget; result: Released; next?: Offer | undefined; pool?: PoolInfo | undefined };

/** "The next one is ready in about N min", or why the pool is closed (waiting for the demo wallet to be restocked,
 *  or closed for good), when no demo escrow waits. The reason is read once the pool says it is closed. */
function PoolLine({ pool }: { pool: PoolInfo | undefined }): ReactNode {
  const { t } = useLang();
  const next = pool && poolNext(pool, Date.now(), demo.pool.estimateReadyMinutes);
  const closed = next?.kind === 'closed';
  const [reason, setReason] = useState<{ key: ReturnType<typeof poolLineKey> }>();
  useEffect(() => {
    if (!closed) return undefined;
    let alive = true;
    void fetchClosedReason(demo.pool.indexPath).then((r) => { if (alive) setReason({ key: poolLineKey(r) }); });
    return () => { alive = false; };
  }, [closed]);
  if (!next || (closed && !reason)) return null;
  return <p data-testid="demo-pool-next">{closed && reason ? t(reason.key)
    : next.kind === 'soon' ? t('demo.poolSoon', { minutes: String(next.minutes) }) : null}</p>;
}

function TxLink({ txid, live }: { txid: string; live: boolean }): ReactNode {
  return live ? <a className="txid" href={explorerLink(config.explorer.mainnetTx, txid)}>{txid}</a>
    : <span className="txid">{txid}</span>;
}

/** `focusOnMount`: the card replaces the button that opened it, so keyboard focus moves to the card. */
export function DemoRelease({ focusOnMount = false }: { focusOnMount?: boolean }): ReactNode {
  const { t } = useLang();
  const self = useRef<HTMLElement>(null);
  useEffect(() => { if (focusOnMount) self.current?.focus(); }, [focusOnMount]);
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [addresses, setAddresses] = useState<string[]>([]);
  useEffect(() => {
    let alive = true;
    (async (): Promise<View> => {
      const o = await offer();
      if (!o) return { kind: 'none' };
      setAddresses(o.addresses);
      return { kind: 'status', target: o.target, status: o.status, payable: o.payable,
        last: o.status === 'paid' ? undefined : await lastTx(o.target), pool: o.pool };
    })().then((v) => { if (alive) setView(v); }, () => { if (alive) setView({ kind: 'error' }); });
    return () => { alive = false; };
  }, []);

  const press = (target: DemoTarget): void => {
    setView({ kind: 'working', target });
    release(target).then(async (result) => {
      setView({ kind: 'done', target, result });
      // A sent release ends this escrow: look for the next one still waiting. A dry one changes nothing.
      if (!result.sent) return;
      announceRelease(target.address);
      const next = target.mode === 'mock' ? undefined
        : await offer(target.mode, new Set([target.address]), addresses).catch(() => undefined);
      if (next?.status === 'paid' && next.payable) setView({ kind: 'done', target, result, next });
      else setView({ kind: 'done', target, result, pool: next?.pool ?? await fetchPool(demo.pool.indexPath) });
    }, () => setView({ kind: 'error' }));
  };

  const live = (target: DemoTarget): boolean => target.mode !== 'mock';
  return (
    <section className="card demo" aria-labelledby="demo-title" data-testid="demo-release" ref={self}
      tabIndex={-1}>
      <h2 id="demo-title" className="h3">{t('demo.title')}</h2>
      <p className="muted small">{t('demo.note', { max: demo.maxSats.toLocaleString('en') })}</p>
      {view.kind === 'loading' && <p className="muted" role="status">{t('demo.reading')}</p>}
      {view.kind === 'none' && <p className="notice" data-testid="demo-none">{t('demo.none')}</p>}
      {view.kind === 'error' && <p className="notice" role="alert">{t('demo.failed')}</p>}
      {view.kind === 'status' && view.status === 'paid' && !view.payable && <p data-testid="demo-closed">{t('demo.poolClosed')}</p>}
      {view.kind === 'status' && view.status === 'paid' && view.payable && (
        <>
          <p>{t('demo.ready', { sats: demo.escrowSats.toLocaleString('en') })}</p>
          {view.target.mode === 'dry' && <p className="muted small">{t('demo.dryNote')}</p>}
          <button type="button" className="btn" onClick={() => press(view.target)}>
            {t(view.target.mode === 'dry' ? 'demo.buttonDry' : 'demo.button')}</button>
        </>
      )}
      {view.kind === 'status' && view.status !== 'paid' && (
        <p data-testid="demo-closed">{t('demo.closed', { status: t(`demo.status.${view.status}`) })}
          {view.last && <> <TxLink txid={view.last} live={live(view.target)} /></>}</p>
      )}
      {view.kind === 'status' && view.status !== 'paid' && <PoolLine pool={view.pool} />}
      {view.kind === 'working' && <p role="status">{t('demo.working')}</p>}
      {view.kind === 'done' && (
        <p role="status" data-testid="demo-result">
          {t(view.result.sent ? 'demo.sent' : 'demo.signed', { bytes: view.result.bytes.toLocaleString('en') })}
          {' '}<TxLink txid={view.result.txid} live={view.result.sent && live(view.target)} />
        </p>
      )}
      {view.kind === 'done' && !view.next && <PoolLine pool={view.pool} />}
      {view.kind === 'done' && view.next && (
        <p data-testid="demo-next">{t('demo.next')}{' '}
          <button type="button" className="btn" onClick={() => view.next &&
            setView({ kind: 'status', target: view.next.target, status: view.next.status, payable: view.next.payable })}>{t('demo.nextButton')}</button>
        </p>
      )}
      {view.kind !== 'none' && view.kind !== 'loading' && 'target' in view && (
        <p className="small muted">{t('demo.escrow')}{' '}
          {live(view.target) ? <a className="txid" href={explorerLink(config.explorer.mainnetAddress, view.target.address)}>
            {view.target.address}</a> : <span className="txid">{view.target.address}</span>}</p>
      )}
    </section>
  );
}
