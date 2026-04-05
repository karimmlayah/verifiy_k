const ITEMS = [
  'Authenticité du contenu',
  'Détection deepfake',
  'Cohérence image–légende',
  'Crédibilité source',
  'Contenu généré par IA',
  'Scores explicables',
  'Clés API sécurisées',
  'Vérification en temps réel',
]

export default function VerifykMarquee() {
  const row = [...ITEMS, ...ITEMS]
  return (
    <div className="vk-marquee-wrap" aria-hidden>
      <div className="vk-marquee-inner">
        {row.map((label, i) => (
          <span key={`${label}-${i}`} className="vk-marquee-item">
            {label}
          </span>
        ))}
      </div>
    </div>
  )
}
