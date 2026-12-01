import { describeAttachment, findInstagramUrls, parseRecord } from '../src/inbox/record';

const sample = JSON.stringify({
  id: '20261201-101500-ABCD1234',
  savedAt: '2026-12-01T10:15:00Z',
  extensionBundleId: 'net.studioedge.tearsheet.collector.TearsheetShare',
  appGroup: 'group.net.studioedge.tearsheet.collector',
  items: [{ index: 0, contentText: 'look https://www.instagram.com/p/AbC123/', userInfoKeys: ['NSExtensionItemAttachmentsKey'] }],
  attachments: [
    {
      itemIndex: 0,
      attachmentIndex: 0,
      kind: 'url',
      registeredTypeIdentifiers: ['public.url', 'public.plain-text'],
      url: 'https://www.instagram.com/p/AbC123/?igsh=xyz',
    },
    {
      itemIndex: 0,
      attachmentIndex: 1,
      kind: 'file',
      registeredTypeIdentifiers: ['public.jpeg'],
      file: { name: 'file-2.jpg', originalName: 'IMG_1.jpg', size: 12345 },
    },
  ],
});

describe('parseRecord', () => {
  it('parses a full record', () => {
    const r = parseRecord(sample);
    expect(r).not.toBeNull();
    expect(r!.attachments).toHaveLength(2);
    expect(r!.attachments[1].file?.size).toBe(12345);
    expect(r!.items[0].userInfoKeys).toEqual(['NSExtensionItemAttachmentsKey']);
  });

  it('rejects bad input', () => {
    expect(parseRecord('not json')).toBeNull();
    expect(parseRecord('{"x":1}')).toBeNull();
    expect(parseRecord('[]')).toBeNull();
  });

  it('keeps unknown kinds as unknown', () => {
    const r = parseRecord(JSON.stringify({ id: 'a', attachments: [{ kind: 'weird' }] }));
    expect(r!.attachments[0].kind).toBe('unknown');
  });
});

describe('describeAttachment and findInstagramUrls', () => {
  it('describes a file attachment with all fields', () => {
    const r = parseRecord(sample)!;
    const line = describeAttachment(r.attachments[1]);
    expect(line).toContain('file-2.jpg');
    expect(line).toContain('12345 bytes');
    expect(line).toContain('public.jpeg');
  });

  it('finds instagram links in attachments and content text, once each', () => {
    const r = parseRecord(sample)!;
    const urls = findInstagramUrls(r);
    expect(urls).toContain('https://www.instagram.com/p/AbC123/?igsh=xyz');
    expect(urls).toContain('https://www.instagram.com/p/AbC123/');
    expect(new Set(urls).size).toBe(urls.length);
  });
});

import { cleanMime } from '../src/core/mime';

describe('cleanMime (contract C15)', () => {
  it('keeps type/subtype only', () => {
    expect(cleanMime('image/jpeg')).toBe('image/jpeg');
    expect(cleanMime('Image/JPEG; charset=binary')).toBe('image/jpeg');
    expect(cleanMime('video/quicktime')).toBe('video/quicktime');
  });
  it('replaces bad values', () => {
    for (const bad of ['', undefined, null, 'jpeg', 'image/', '/png', 'image/jp\neg', 'image/jpeg\u0000', 'a b/c', 'x'.repeat(300) + '/y']) {
      expect(cleanMime(bad as string)).toBe('application/octet-stream');
    }
  });
});

import { recordToAdds } from '../src/core/ingest';

describe('Safari records (F16)', () => {
  const rec = (att: object) =>
    parseRecord(JSON.stringify({ id: 'r1', savedAt: '', extensionBundleId: 'x.safari', appGroup: 'g', items: [{ index: 0 }], attachments: [{ itemIndex: 0, attachmentIndex: 0, kind: 'url', registeredTypeIdentifiers: [], ...att }], mode: 'auto' }))!;
  it('"Save this page" becomes a bookmark link item', () => {
    const { adds } = recordToAdds(rec({ url: 'https://example.org/p', page: true, suggestedName: 'A page' }), '/g/inbox/r1');
    expect(adds).toHaveLength(1);
    expect(adds[0].source).toMatchObject({ type: 'link', bookmark: true, url: 'https://example.org/p', title: 'A page' });
    expect(adds[0].itemSource).toBe('safari');
  });
  it('"Save picture" downloads the picture itself', () => {
    const { adds } = recordToAdds(rec({ url: 'https://example.org/a.jpg', direct: true, pageUrl: 'https://example.org/p' }), '/g/inbox/r1');
    expect(adds[0].source).toMatchObject({ type: 'remote', url: 'https://example.org/a.jpg' });
  });
});
