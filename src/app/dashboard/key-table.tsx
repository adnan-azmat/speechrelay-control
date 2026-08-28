// Next.js App Router page modules may export only well-known members (default,
// metadata, ...), so the table cannot live in page.tsx: exporting it there fails
// `next build` type checking with TS2344. It is its own module so both the page
// and the test can import it.
export type DashboardKey = {
  key_id: string;
  project_id: string;
  label: string;
  created_at: Date;
  revoked_at: Date | null;
  last_used_at: Date | null;
};

function formatDate(date: Date | null) {
  return date ? date.toLocaleString() : "Never";
}

export function KeyTable({ keys }: { keys: DashboardKey[] }) {
  return (
    <table>
      <thead>
        <tr>
          <th>Label</th>
          <th>Key ID</th>
          <th>Created</th>
          <th>Last used</th>
          <th>Status</th>
        </tr>
      </thead>
      <tbody>
        {keys.map((key) => (
          <tr key={key.key_id}>
            <td>{key.label}</td>
            <td>{key.key_id}</td>
            <td>{formatDate(key.created_at)}</td>
            <td>{formatDate(key.last_used_at)}</td>
            <td>
              {key.revoked_at
                ? `Revoked ${formatDate(key.revoked_at)}`
                : "Active"}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
