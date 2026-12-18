'use client';

import { useEffect, useState } from 'react';
import Image from 'next/image';
import { clientPortal } from '@/lib/client-api';
import type { ClientGalleryImage } from '@/lib/client-api';

export default function ClientGalleryPage() {
  const [images, setImages] = useState<ClientGalleryImage[]>([]);
  const [loading, setLoading] = useState(true);
  const [lightbox, setLightbox] = useState<string | null>(null);

  useEffect(() => { clientPortal.gallery().then(setImages).finally(() => setLoading(false)); }, []);

  if (loading) return <p className="text-sm" style={{ color: 'var(--muted)' }}>Loading…</p>;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold" style={{ color: 'var(--ink)' }}>Site Gallery</h1>
        <p className="mt-1 text-xs" style={{ color: 'var(--muted)' }}>Daily site progress images.</p>
      </div>

      {images.length === 0 ? (
        <div className="rounded-lg p-10 text-center text-sm" style={{ background: 'var(--panel)', border: '1px solid var(--line)', color: 'var(--muted)' }}>
          No images uploaded yet.
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {images.map((img) => (
            <button key={img._id} onClick={() => setLightbox(img.imageUrl)}
              className="group relative aspect-square rounded-lg overflow-hidden text-left" style={{ border: '1px solid var(--line)' }}>
              <Image src={img.thumbnailUrl || img.imageUrl} alt={img.caption} fill className="object-cover transition-transform group-hover:scale-105" />
              <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent p-2">
                <p className="text-[11px] text-white line-clamp-1">{img.caption}</p>
                <p className="text-[10px] text-white/70">{img.date}</p>
              </div>
            </button>
          ))}
        </div>
      )}

      {lightbox && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/80 p-4" onClick={() => setLightbox(null)}>
          <div className="relative max-h-[85vh] max-w-4xl">
            <Image src={lightbox} alt="Site image" width={1200} height={800} className="max-h-[85vh] w-auto rounded-lg" />
            <button onClick={() => setLightbox(null)} className="absolute -top-3 -right-3 grid h-8 w-8 place-items-center rounded-full bg-white text-sm font-bold text-black shadow">✕</button>
          </div>
        </div>
      )}
    </div>
  );
}
