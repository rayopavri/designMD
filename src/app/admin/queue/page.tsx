import BundlesClient from '../bundles/BundlesClient';
import { activeModelLabel } from '@/lib/ai/active-model';

// The reviewer queue is the bundles admin screen locked to pending review:
// same list, detail panel, edit form and bulk actions, pending bundles only.
export default function Page() {
  return <BundlesClient modelLabel={activeModelLabel()} queue />;
}
