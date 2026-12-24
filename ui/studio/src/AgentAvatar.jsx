import React from 'react';
import './avatars.css';

export function AgentAvatar({ i = 0 }) {
  return <span aria-hidden="true" className={'traceAvatar plush-' + (i % 3)} />;
}
