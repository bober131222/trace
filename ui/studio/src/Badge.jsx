import React from 'react';
import chatgpt from '../../identity/providers/openai.svg';
import codex from '../../identity/providers/codex-color.svg';
import claude from '../../identity/providers/claudecode-color.svg';
import ollama from '../../identity/providers/ollama.svg';
const marks = { chatgpt, codex, claude, ollama };
export function Badge({ id }) {
  return (
    <img
      className={'providerMark ' + id}
      width="30"
      height="30"
      src={marks[id]}
      alt=""
      aria-hidden="true"
    />
  );
}
