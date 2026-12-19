import { ApiStatus } from '../api-status/api-status';

export default function HomePage() {
  return (
    <div className="flex max-w-xl flex-col gap-4">
      <h1 className="text-2xl font-semibold">Огляд</h1>
      <ApiStatus />
    </div>
  );
}
