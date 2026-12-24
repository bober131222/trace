import React, { useEffect, useRef, useState } from 'react';
import scene from '../../identity/workshop.webp';
import { watch } from './workshop-motion';
import './workshop.css';

export const roles = [
  { name: 'Архитектор', color: '#ff9862' },
  { name: 'Разработчик', color: '#d3b3ff' },
  { name: 'Ревьюер', color: '#99dbb9' },
];

export function useStory() {
  const [active, select] = useState(0);
  return { active, select };
}

export function Workshop({ review }) {
  const blocks = review ? ['тест', 'charge', 'cashback'] : ['signup', 'queue', 'sendEmail'];
  const stage = useRef(null);
  useEffect(() => {
    const view = watch(stage.current);
    return () => view.stop();
  }, []);
  return (
    <div className="workshop" ref={stage} id="workshop" aria-hidden="true">
      <div className="workshopArt">
        <img src={scene} alt="" className="workshopStill" fetchPriority="high" width="1536" height="1024" />
        <canvas className="workshopGL" />
        <canvas className="workshopEyes" />
        {blocks.map((name, i) => (
          <span key={name} className={'deskBlock block' + i}>
            {name}
          </span>
        ))}
      </div>
    </div>
  );
}
