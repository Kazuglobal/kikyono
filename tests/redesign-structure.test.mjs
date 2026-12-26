import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

function read(relativePath) {
  return readFileSync(new URL('../' + relativePath, import.meta.url), 'utf8');
}

test('main page keeps its hero and team, schedule, voice, joining and gallery sections', () => {
  const template = read('src/app.component.html');
  for (const text of ['打て、走れ、', '笑え。', 'チーム紹介', '主な大会実績', 'スケジュール',
    '選手・保護者の声', '入団案内', 'ギャラリー', '体験申込・お問い合わせはこちら']) {
    assert.ok(template.includes(text), text);
  }
});

test('header links reach sections on this page, including the contact form', () => {
  const menu = read('src/components/header/header.component.ts');
  const template = read('src/app.component.html') + read('src/components/footer/footer.component.html');
  const links = [...menu.matchAll(/path: '#([^']+)', label: '([^']+)'/g)];
  assert.deepEqual(links.map(link => link[2]), ['ホーム', 'チーム紹介', '大会実績', 'スケジュール', '入団案内', 'お問い合わせ']);
  for (const [, id] of links) assert.ok(template.includes('id="' + id + '"'), id);
  assert.match(read('src/components/header/header.component.html'), /体験入団する/);
});

test('intro and footer keep the brand and direct visitors to the contact form', () => {
  const intro = read('src/components/intro-animation/intro-animation.component.html');
  const footer = read('src/components/footer/footer.component.html');
  assert.match(intro, /KIKYONO/i);
  assert.match(intro, /VIOLETS/i);
  assert.match(intro, /一球に想いを込めて/);
  assert.match(footer, /KIKYONO VIOLETS BASEBALL TEAM/);
  assert.match(footer, /aria-label="お問い合わせフォーム"/);
  assert.match(footer, /type="submit"/);
  assert.doesNotMatch(footer, /mailto:|@gmail\.com/i);
});

test('gallery and player introduction reference local assets with descriptive alternatives', () => {
  const template = read('src/app.component.html');
  const gallery = template.slice(template.indexOf('<section id="gallery"')).split('</section>')[0];
  const images = [...gallery.matchAll(/<source type="image\/webp" srcset="([^"]+)"\s*\/>\s*<img\s+src="([^"]+)"\s+alt="([^"]+)"/g)];
  assert.equal(images.length, 6);
  for (const [, webp, src] of images) {
    assert.match(src, /^\/assets\/images\/[\w-]+\.jpg$/);
    assert.equal(webp, src.replace(/\.jpg$/, '.webp'));
  }
  const players = [...read('src/app.component.ts').matchAll(/src: '(\/assets\/images\/player-intro\/player-\d+)\.png', webp: '([^']+)', alt: '[^']+'/g)];
  assert.equal(players.length, 11);
  for (const [, base, webp] of players) assert.equal(webp, base + '.webp');
});

test('player intro keeps its title and photos sized when viewport units resolve to zero', () => {
  const styles = read('src/styles.css');
  assert.match(styles, /\.player-showcase\s*\{[^}]*container-type:\s*size\b/);
  assert.match(styles, /\.player-showcase__copy h2\s*\{[^}]*white-space:\s*nowrap\b/);

  // Check every breakpoint, including short phones with the browser controls visible.
  for (const part of ['copy', 'player img', 'field']) {
    const rules = styles.match(new RegExp('\\.player-showcase__' + part + '\\s*\\{[^}]*\\}', 'g'));
    assert.ok(rules, part);
    assert.doesNotMatch(rules.join('\n'), /(?:width|height)\s*:[^;{}]*\d[sdl]?v[wh]\b/i, part);
  }
});
