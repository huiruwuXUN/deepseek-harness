/**
 * Model control on the plan-review card: names the model the approved plan
 * runs on and switches the Session to another catalog entry without leaving
 * the review.
 *
 * The switch is the composer seat's own Session selection, so the request that
 * carries out the plan uses it. A selection in flight disables the trigger and
 * reports itself through the owner, which keeps the review's approval disabled
 * until the new selection is recorded.
 */
import { useCallback, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'
import {
  IconChevronDownOutlineRegular, IconWarningOutlineRegular, Menu, StateDot, Toast,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { ModelSelection } from '@deepseek-ai/dsh-api-remotes/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: pulls the question package's plan-review SlotMap declaration.
import type {} from '@deepseek-ai/dsh-client-ui-user-questions/client'
import type { ModelDirectoryState } from './directory.ts'
import { orderModelProviders } from './provider-order.ts'
import css from './PlanReviewModel.module.css'

/** Business face injected by the model-selection plugin's slot registration. */
export interface PlanReviewModelInjected {
  /** Whether this Session may use Agent-bound model inspection and selection. */
  available: boolean
  /** Ensure the shared catalog is loaded (failures land on the store). */
  load: () => void
  /** Submit a complete selection; undefined when this Session cannot select. */
  select: (selection: ModelSelection) => Promise<RemoteResult<void> | undefined>
  /** The Session's shared directory, bound to `useDirectory` by the renderer. */
  hooks: { directory: SnapshotStore<ModelDirectoryState> }
}

/**
 * Component props: the owner notification this control reports through, the
 * injected face, and the `model` locale seat.
 */
export type PlanReviewModelProps =
  Pick<PropsRuntime<'conversation.plan-review.model'>, 'onPendingChange'>
  & InjectFace<PlanReviewModelInjected>
  & PropsLocale<'model'>

/** One selectable row's id: an opaque provider/model key resolved by lookup, never parsed. */
function rowId(providerId: string, modelId: string): string {
  return `${providerId}/${modelId}`
}

/** The catalog entry the directory's current selection names, when present. */
function currentModel(state: ModelDirectoryState): { provider: string; model: string; name: string } | undefined {
  for (const group of state.groups) {
    for (const model of group.models) {
      if (group.id === state.current?.provider && model.id === state.current.model) {
        return { provider: group.id, model: model.id, name: model.name }
      }
    }
  }
  return undefined
}

/**
 * Render the plan-review model trigger and its catalog menu.
 * @param props - the Session directory, selection callbacks, owner share, and copy.
 * @returns the trigger with its portaled menu, or null for an addressed subagent Session.
 */
export function PlanReviewModel({
  available, load, select, useDirectory, onPendingChange, t,
}: PlanReviewModelProps) {
  const state = useDirectory(snapshot => snapshot)
  const [open, setOpen] = useState(false)
  const [toast, setToast] = useState<{ seq: number; text: string } | null>(null)
  const toastSeq = useRef(0)
  const busy = state.pending !== null
  const current = currentModel(state)
  const selectedId = current === undefined ? undefined : rowId(current.provider, current.model)
  const loading = state.current === null && state.status === 'loading'
  const label = loading ? t('trigger.loading') : current?.name ?? t('trigger.fallback')

  const menu = useMemo(() => {
    const items: MenuEntry[] = []
    const selections = new Map<string, ModelSelection>()
    for (const group of orderModelProviders(state.groups)) {
      items.push({
        type: 'label', id: `group:${group.id}`,
        text: group.id === 'deepseek-account' ? t('provider.account') : group.name,
      })
      for (const model of group.models) {
        const id = rowId(group.id, model.id)
        const effort = model.reasoning?.defaultEffort
        selections.set(id, {
          provider: group.id,
          model: model.id,
          ...effort === undefined ? {} : { reasoningEffort: effort },
        })
        items.push({ id, label: model.name })
      }
    }
    for (const failure of state.failures) {
      items.push({
        type: 'label',
        id: `failure:${failure.id}`,
        text: t('warning.groupLoad', {
          name: failure.id === 'deepseek-account' ? t('provider.account') : failure.name,
          message: failure.message,
        }),
      })
    }
    if (items.length === 0) {
      items.push({
        type: 'label',
        id: 'status',
        text: state.status === 'loading' ? t('status.loading') : t('empty.models'),
      })
    }
    return { items, selections }
  }, [state.groups, state.failures, state.status, t])

  const report = useCallback((text: string): void => {
    toastSeq.current += 1
    setToast({ seq: toastSeq.current, text })
  }, [])

  const closeMenu = useCallback((): void => { setOpen(false) }, [])
  const clearToast = useCallback((): void => { setToast(null) }, [])
  const toggleMenu = useCallback((): void => {
    if (open) { setOpen(false); return }
    load()
    setOpen(true)
  }, [load, open])

  const choose = useCallback((id: string): void => {
    setOpen(false)
    const selection = menu.selections.get(id)
    /* v8 ignore next -- provider and status label rows are non-interactive, so
       only map members reach this callback. */
    if (selection === undefined) return
    if (selection.provider === state.current?.provider && selection.model === state.current.model) return
    onPendingChange(true)
    void select(selection).then(
      (result) => {
        if (result !== undefined && !result.ok) {
          report(result.error.code === 'session/writer-held'
            ? t('error.sessionInUse')
            : t('error.action', { message: `${result.error.code}: ${result.error.message}` }))
        }
      },
      (cause: unknown) => {
        report(t('error.action', { message: cause instanceof Error ? cause.message : String(cause) }))
      },
    ).finally(() => { onPendingChange(false) })
  }, [menu.selections, onPendingChange, report, select, state.current, t])

  if (!available) return null

  return (
    <div className={css.root}>
      <Menu
        open={open}
        items={menu.items}
        selectedId={selectedId}
        onSelect={choose}
        onClose={closeMenu}
        side="top"
        align="end"
        portal
        compact
        minWidthFromAnchor
        anchor={(
          <button
            type="button"
            className={css.trigger}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-busy={busy}
            title={t('plan.tooltip')}
            disabled={busy}
            onClick={toggleMenu}
          >
            <span className={css.label}>{t('plan.trigger', { model: label })}</span>
            {busy
              ? <StateDot state="ongoing" />
              : (
                <span className={clsx(css.chevron, open && css.chevronOpen)} aria-hidden>
                  <IconChevronDownOutlineRegular />
                </span>
              )}
          </button>
        )}
      />
      {toast !== null && (
        <Toast
          key={toast.seq}
          text={toast.text}
          icon={<IconWarningOutlineRegular />}
          onDone={clearToast}
        />
      )}
    </div>
  )
}
