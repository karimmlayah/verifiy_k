import { useEffect, useRef, useState } from 'react'

/**
 * Curseur custom (style template) — désactivé si pas de souris fine ou si reduced-motion.
 * Les champs texte gardent le curseur système.
 */
export default function VerifykCursor() {
  const [on, setOn] = useState(false)
  const pos = useRef({ x: 0, y: 0 })
  const ring = useRef({ x: 0, y: 0 })
  const dotEl = useRef<HTMLDivElement>(null)
  const ringEl = useRef<HTMLDivElement>(null)
  const raf = useRef(0)

  useEffect(() => {
    const fine = window.matchMedia('(pointer: fine)').matches
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (!fine || reduce) return

    setOn(true)
    document.documentElement.classList.add('vk-cursor-on')

    const move = (e: MouseEvent) => {
      pos.current = { x: e.clientX, y: e.clientY }
      const d = dotEl.current
      if (d) d.style.transform = `translate3d(${e.clientX - 6}px, ${e.clientY - 6}px, 0)`
    }

    const loop = () => {
      const t = pos.current
      const r = ring.current
      r.x += (t.x - r.x) * 0.12
      r.y += (t.y - r.y) * 0.12
      const el = ringEl.current
      if (el) el.style.transform = `translate3d(${r.x - 18}px, ${r.y - 18}px, 0)`
      raf.current = requestAnimationFrame(loop)
    }

    window.addEventListener('mousemove', move)
    raf.current = requestAnimationFrame(loop)

    return () => {
      document.documentElement.classList.remove('vk-cursor-on')
      window.removeEventListener('mousemove', move)
      cancelAnimationFrame(raf.current)
    }
  }, [])

  if (!on) return null

  return (
    <>
      <div ref={dotEl} className="vk-cursor" aria-hidden />
      <div ref={ringEl} className="vk-cursor-ring" aria-hidden />
    </>
  )
}
