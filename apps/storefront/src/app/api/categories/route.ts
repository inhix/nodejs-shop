import { listCategories } from '../../../site/category-list';

/** The categories for the header's menu (#349). */
export function GET(request: Request): Promise<Response> {
  return listCategories(request);
}
