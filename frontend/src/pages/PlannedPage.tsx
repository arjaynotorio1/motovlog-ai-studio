interface Props {
  title: string
  note: string
  detail: string
}

export default function PlannedPage({ title, note, detail }: Props) {
  return (
    <div>
      <div className="page-head">
        <div>
          <h1>{title}</h1>
          <p className="page-sub muted">{note}</p>
        </div>
      </div>
      <div className="empty-state">
        <p>Not implemented in this build.</p>
        <p className="muted">{detail}</p>
      </div>
    </div>
  )
}
