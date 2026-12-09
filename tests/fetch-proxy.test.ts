import { describe, expect, it } from 'vitest';
import { _test } from '../server/fetch-proxy';

const { parseRobots, robotsAllows, isPrivate } = _test;

describe('robots.txt', () => {
  const rules = parseRobots(`
User-agent: Googlebot
Disallow: /

User-agent: *
Disallow: /private/
Disallow: /*.php$
Allow: /private/comics/
`);
  it('uses only the rules for every robot (*)', () => {
    expect(robotsAllows(rules, '/episode/1.html')).toBe(true);
  });
  it('honours Disallow, wildcards and end anchors', () => {
    expect(robotsAllows(rules, '/private/notes.html')).toBe(false);
    expect(robotsAllows(rules, '/reader.php')).toBe(false);
    expect(robotsAllows(rules, '/reader.php?x=1')).toBe(true);
  });
  it('lets the longer Allow win', () => {
    expect(robotsAllows(rules, '/private/comics/ep1.jpg')).toBe(true);
  });
  it('allows everything when there are no rules', () => {
    expect(robotsAllows(parseRobots(''), '/anything')).toBe(true);
  });
});

describe('private address check', () => {
  it('blocks local and private networks', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.5', '172.20.0.1', '169.254.1.1', '::1', 'fd00::1']) expect(isPrivate(ip)).toBe(true);
  });
  it('allows public addresses', () => {
    for (const ip of ['93.184.216.34', '1.1.1.1', '2606:4700::1111']) expect(isPrivate(ip)).toBe(false);
  });
});
