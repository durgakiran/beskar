import type { GlideboardPreferences, GlideboardPreferenceStorage } from '@durgakiran/glideboard';
import { boardUrl, jsonRequest } from './api';

export function whiteboardPreferenceStorage(spaceId: string, pageId: string, accountId: string): GlideboardPreferenceStorage {
    const url = `${boardUrl(spaceId, pageId)}/preferences?${new URLSearchParams({ accountId })}`;
    return {
        load: signal => jsonRequest<GlideboardPreferences | null>(url, { signal }),
        save: (changes, initial) => jsonRequest<GlideboardPreferences>(url, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ changes, initial }),
            keepalive: true,
        }),
    };
}
