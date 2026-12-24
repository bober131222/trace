import React from 'react';
import logo from './identity/trace.svg';
import './identity/wordmark.css';

export function TraceBrand() {
  return (
    <span className="traceWordmark">
      <img src={logo} width="30" height="26" alt="" />
      <span className="traceName">TRACE</span>
    </span>
  );
}
