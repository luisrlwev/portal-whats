import { Fragment } from 'react';
import { textLinks } from '../client/links.ts';

export function LinkedText({ text }: { text: string }) {
  return <>{textLinks(text).map(({ text: value, href }, index) => href
    ? <a key={index} className="text-link" href={href} target="_blank" rel="noreferrer">{value}</a>
    : <Fragment key={index}>{value}</Fragment>)}</>;
}
