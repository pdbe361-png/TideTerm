// Deliver the latest UI work at most once per animation frame. Immediate
// terminal input and parsing are still driven by the existing events.
export function frameTask(
  work: () => void,
  request = (cb: FrameRequestCallback) => requestAnimationFrame(cb),
  cancel = (id: number) => cancelAnimationFrame(id),
) {
  let pending: number | undefined
  return {
    schedule() {
      if (pending !== undefined) return
      pending = request(() => {
        pending = undefined
        work()
      })
    },
    clear() {
      if (pending !== undefined) cancel(pending)
      pending = undefined
    },
  }
}
