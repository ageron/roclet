import {transform} from '../ports/roc.mjs';

export function packageLabel(url) {
  try {
    const parsed=new URL(url),parts=parsed.pathname.split('/');
    if(parsed.hostname==='github.com' && parts[3]==='releases' && parts[4]==='download')return `${parts[2]} ${parts[5]}`;
    return parts.at(-1)||parsed.hostname;
  } catch {return 'package';}
}

// Labels come from URL.pathname or hostname, so newlines in URLs are escaped.
export function packageProgressText(details) {
  const label=packageLabel(details.url);
  switch(details.phase) {
    case 'waiting':return transform(40,label);
    case 'downloading':return transform(41,[label,details.received,details.total].join('\n'));
    case 'verifying':return transform(42,label);
    case 'retrying':return transform(43,[label,details.attempt,details.attempts,Math.ceil(details.waitMs ?? 0)].join('\n'));
    default:return transform(44,label);
  }
}
