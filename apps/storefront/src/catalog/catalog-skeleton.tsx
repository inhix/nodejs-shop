import { Card, CardContent, Skeleton } from '@shop/ui';

const CARDS = 8;

/** The listing's loading state: the page's layout with placeholder cards. */
export function CatalogSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      <Skeleton className="h-9 w-48" />
      <Skeleton className="h-8 w-full" />
      <div className="grid gap-8 md:grid-cols-[14rem_1fr]">
        <div className="flex flex-col gap-2">
          {Array.from({ length: 6 }, (_, index) => (
            <Skeleton key={index} className="h-6 w-full" />
          ))}
        </div>
        <ul className="grid grid-cols-2 gap-4 lg:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: CARDS }, (_, index) => (
            <li key={index}>
              <Card className="pt-0">
                <Skeleton className="aspect-square rounded-none" />
                <CardContent className="flex flex-col gap-2">
                  <Skeleton className="h-4 w-3/4" />
                  <Skeleton className="h-5 w-1/2" />
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
