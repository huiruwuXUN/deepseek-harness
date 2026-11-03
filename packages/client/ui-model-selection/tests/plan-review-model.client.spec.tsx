// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type { ModelSelection } from '@deepseek-ai/dsh-api-remotes/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ComponentProps } from 'react'
import type { ModelDirectoryState } from '../src/client/directory.ts'
import { PlanReviewModel } from '../src/client/PlanReviewModel.tsx'
import { zh } from '../src/client/locales.ts'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'

// The control's key domain is model ∪ common; the stub mirrors the real lookup
// chain: package dictionary, then common vocabulary, then the key.
const t: ComponentProps<typeof PlanReviewModel>['t'] = (key, params) => {
  const template = (zh as Record<string, string>)[key]
    ?? (commonZh as Record<string, string>)[key]
    ?? key
  return params === undefined
    ? template
    : template.replace(/\{(\w+)\}/g, (match, name: string) => name in params ? String(params[name]) : match)
}

const reasoning = {
  efforts: [{ id: 'high', name: 'High' }, { id: 'max', name: 'Max' }],
  defaultEffort: 'high',
}

function state(overrides: Partial<ModelDirectoryState> = {}): ModelDirectoryState {
  return {
    current: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    routable: true,
    groups: [{
      id: 'deepseek-official',
      name: 'DeepSeek',
      models: [
        { id: 'deepseek-v4-flash', name: 'DeepSeek-V4-Flash', reasoning },
        { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro', reasoning: { ...reasoning, defaultEffort: 'max' } },
        // No reasoning metadata: the row keeps the adapter's own default rather
        // than pinning an effort the catalog never advertised.
        { id: 'deepseek-v4-lite', name: 'DeepSeek-V4-Lite' },
      ],
    }, {
      id: 'deepseek-account',
      name: 'DeepSeek Account',
      models: [{ id: 'account-model', name: 'Account model' }],
    }],
    failures: [],
    status: 'ready',
    pending: null,
    error: null,
    ...overrides,
  }
}

afterEach(cleanup)

type Props = ComponentProps<typeof PlanReviewModel>

/** Props the slot renderer would hand this entry, over one live directory value. */
function fixture(value: ModelDirectoryState, overrides: Partial<Props> = {}) {
  const store = createSnapshotStore(value)
  const props: Props = {
    available: true,
    load: vi.fn(),
    select: vi.fn(async (_selection: ModelSelection) => ({ ok: true as const, value: undefined })),
    useDirectory: <T,>(selector: (snapshot: ModelDirectoryState) => T): T => selector(store.getSnapshot()),
    onPendingChange: vi.fn(),
    t,
    ...overrides,
  }
  return { store, props }
}

describe('PlanReviewModel', () => {
  it('names the current model and submits the chosen catalog entry with its default effort', async () => {
    const { store, props } = fixture(state())
    const select = vi.fn(async (selection: ModelSelection) => {
      store.update((snapshot) => { snapshot.current = selection })
      return { ok: true as const, value: undefined }
    })
    const view = render(<PlanReviewModel {...props} select={select} />)

    const trigger = screen.getByRole('button', { name: '执行模型：DeepSeek-V4-Flash' })
    fireEvent.click(trigger)

    expect(props.load).toHaveBeenCalled()
    expect(screen.getByText('DeepSeek')).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: 'DeepSeek-V4-Flash' })).toBeTruthy()

    fireEvent.click(screen.getByRole('menuitem', { name: 'DeepSeek-V4-Pro' }))

    expect(select).toHaveBeenCalledWith({
      provider: 'deepseek-official', model: 'deepseek-v4-pro', reasoningEffort: 'max',
    })
    expect(props.onPendingChange).toHaveBeenNthCalledWith(1, true)
    await waitFor(() => { expect(props.onPendingChange).toHaveBeenLastCalledWith(false) })
    expect(screen.queryByRole('menuitem', { name: 'DeepSeek-V4-Pro' })).toBeNull()
    view.rerender(<PlanReviewModel {...props} select={select} />)
    expect(screen.getByRole('button', { name: '执行模型：DeepSeek-V4-Pro' })).toBeTruthy()
  })

  it('closes without a submission when the current model is chosen again', () => {
    const { props } = fixture(state())
    render(<PlanReviewModel {...props} />)
    const trigger = screen.getByRole('button', { name: '执行模型：DeepSeek-V4-Flash' })
    fireEvent.click(trigger)
    fireEvent.click(trigger)
    expect(screen.queryByRole('menuitem', { name: 'DeepSeek-V4-Flash' })).toBeNull()
    expect(props.load).toHaveBeenCalledTimes(1)
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: 'DeepSeek-V4-Flash' }))
    expect(props.select).not.toHaveBeenCalled()
    expect(props.onPendingChange).not.toHaveBeenCalled()
    expect(screen.queryByRole('menuitem', { name: 'DeepSeek-V4-Flash' })).toBeNull()
  })

  it('closes on Escape', () => {
    const { props } = fixture(state())
    render(<PlanReviewModel {...props} />)
    const trigger = screen.getByRole('button', { name: '执行模型：DeepSeek-V4-Flash' })
    fireEvent.click(trigger)
    fireEvent.keyDown(trigger, { key: 'Escape' })
    expect(screen.queryByRole('menuitem', { name: 'DeepSeek-V4-Flash' })).toBeNull()
  })

  it('reports writer contention as another running DSH instance and releases the review', async () => {
    const { props } = fixture(state())
    const select = vi.fn(async () => ({
      ok: false as const,
      error: new RemoteError('session/writer-held', 'writer held', { sessionId: 'reviewed' as SessionId }),
    }))
    render(<PlanReviewModel {...props} select={select} />)
    fireEvent.click(screen.getByRole('button', { name: '执行模型：DeepSeek-V4-Flash' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'DeepSeek-V4-Pro' }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(zh['error.sessionInUse']) })
    expect(props.onPendingChange).toHaveBeenLastCalledWith(false)
  })

  it('reports a failed selection with its code, and a rejected transport error by message', async () => {
    const first = fixture(state())
    const unavailable = vi.fn(async () => ({
      ok: false as const,
      error: new RemoteError('session/model-unavailable', 'no route', { provider: 'deepseek-official', model: 'deepseek-v4-pro' }),
    }))
    const view = render(<PlanReviewModel {...first.props} select={unavailable} />)
    fireEvent.click(screen.getByRole('button', { name: '执行模型：DeepSeek-V4-Flash' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'DeepSeek-V4-Pro' }))
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe('模型操作失败：session/model-unavailable: no route')
    })
    view.unmount()

    const second = fixture(state())
    const offline = vi.fn(async () => { throw new Error('socket closed') })
    render(<PlanReviewModel {...second.props} select={offline} />)
    fireEvent.click(screen.getByRole('button', { name: '执行模型：DeepSeek-V4-Flash' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'DeepSeek-V4-Pro' }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('模型操作失败：socket closed') })
    expect(second.props.onPendingChange).toHaveBeenLastCalledWith(false)
  })

  it('stringifies a non-Error transport rejection', async () => {
    const { props } = fixture(state())
    const offline = vi.fn(async () => { throw 'socket closed' })
    render(<PlanReviewModel {...props} select={offline} />)
    fireEvent.click(screen.getByRole('button', { name: '执行模型：DeepSeek-V4-Flash' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'DeepSeek-V4-Pro' }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('模型操作失败：socket closed') })
    expect(props.onPendingChange).toHaveBeenLastCalledWith(false)
  })

  it('dismisses its failure notice when the banner lifetime ends', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const { props } = fixture(state())
      const select = vi.fn(async () => ({
        ok: false as const,
        error: new RemoteError('session/writer-held', 'writer held', { sessionId: 'reviewed' as SessionId }),
      }))
      render(<PlanReviewModel {...props} select={select} />)
      fireEvent.click(screen.getByRole('button', { name: '执行模型：DeepSeek-V4-Flash' }))
      fireEvent.click(screen.getByRole('menuitem', { name: 'DeepSeek-V4-Pro' }))
      await waitFor(() => { expect(screen.getByRole('alert')).toBeTruthy() })
      act(() => { vi.advanceTimersByTime(4001) })
      expect(screen.queryByRole('alert')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the trigger disabled and shows the in-flight selection', () => {
    const { props } = fixture(state({
      pending: { provider: 'deepseek-official', model: 'deepseek-v4-pro' },
      status: 'selecting',
    }))
    render(<PlanReviewModel {...props} />)
    const trigger = screen.getByRole('button', { name: '执行模型：DeepSeek-V4-Flash' })
    expect(trigger.hasAttribute('disabled')).toBe(true)
    expect(trigger.querySelector('[data-state="ongoing"]')).not.toBeNull()
    fireEvent.click(trigger)
    expect(screen.queryByRole('menuitem', { name: 'DeepSeek-V4-Pro' })).toBeNull()
  })

  it('names a loading or missing selection and lists provider failures after the groups', () => {
    const loading = fixture(state({ current: null, status: 'loading', groups: [] }))
    const first = render(<PlanReviewModel {...loading.props} />)
    expect(screen.getByRole('button', { name: '执行模型：正在加载模型…' })).toBeTruthy()
    first.unmount()

    const empty = fixture(state({ current: null, groups: [], failures: [] }))
    const view = render(<PlanReviewModel {...empty.props} />)
    fireEvent.click(screen.getByRole('button', { name: '执行模型：请选择模型' }))
    expect(screen.getByText('暂无可用模型')).toBeTruthy()
    empty.store.set(state({
      current: null,
      groups: [],
      failures: [
        { id: 'deepseek-account', name: 'DeepSeek Account', message: 'offline' },
        { id: 'external', name: 'External', message: 'unauthorized' },
      ],
    }))
    view.rerender(<PlanReviewModel {...empty.props} />)
    expect(screen.getByText('DeepSeek 账号 加载失败：offline')).toBeTruthy()
    expect(screen.getByText('External 加载失败：unauthorized')).toBeTruthy()
  })

  it('renders nothing for an addressed subagent session', () => {
    const { props } = fixture(state(), { available: false })
    render(<PlanReviewModel {...props} />)
    expect(screen.queryByRole('button')).toBeNull()
  })
})
