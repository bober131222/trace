import React, { useState } from 'react';
import './order-map.css';

const initial = [[.1,.18],[.5,.85],[.9,.18]];
const clamp = x => Math.max(0, Math.min(1,x));

function CallCanvas({nodes, selected, select}) {
  const board = React.useRef(null);
  const drag = React.useRef(null);
  const [points, move] = useState(initial);
  const [width, resize] = useState(0);
  React.useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => resize(entry.contentRect.width));
    observer.observe(board.current);
    return () => observer.disconnect();
  }, []);
  const vertical = width < 690;
  const w = vertical ? Math.min(198,width * .72) : Math.min(210,width * .24);
  const h = vertical ? 78 : 104;
  const height = vertical ? 450 : 320;
  const dx = vertical ? width-w-12 : (width-3*w-96)/3;
  const dy = vertical ? (height-3*h-88)/3 : height-h-16;
  const boxes = points.map(([x,y],i) => ({
    left: vertical ? 6+y*dx : 8+i*(w+40+dx)+x*dx,
    top: vertical ? 8+i*(h+36+dy)+x*dy : 8+y*dy,
  }));
  function shift(i, origin, x, y) {
    const a = x/dx, b = y/dy;
    const point = [clamp(origin[0]+(vertical?b:a)),clamp(origin[1]+(vertical?a:b))];
    move(old => old.map((p,j) => i===j ? point : p));
  }
  return <>
    <div className="orderTools">Карта вызовов<button onClick={() => move(initial)}>Сбросить позиции</button></div>
    <div ref={board} className="orderPath" style={{height}}>
      <svg width="100%" height="100%" aria-hidden="true">
        <defs><marker id="orderTip" markerWidth="7" markerHeight="7" refX="6" refY="3" orient="auto"><path fill="#ff9062" d="M0 0 L6 3 L0 6Z"/></marker></defs>
        {width>0 && boxes.slice(1).map((next,i) => {
          const x = boxes[i].left+(vertical?w/2:w), y = boxes[i].top+(vertical?h:h/2);
          const u = next.left+(vertical?w/2:0), v = next.top+(vertical?0:h/2);
          const a = (x+u)/2, b = (y+v)/2;
          const d = vertical ? 'M'+x+' '+y+' C'+x+' '+b+' '+u+' '+b+' '+u+' '+v
            : 'M'+x+' '+y+' C'+a+' '+y+' '+a+' '+v+' '+u+' '+v;
          return <path key={i} d={d} stroke="#ff9062" strokeWidth="2" fill="none" markerEnd="url(#orderTip)"/>;
        })}
      </svg>
      {nodes.map(([title,name],i) => <button key={name} style={{...boxes[i],width:w,height:h}}
        aria-pressed={selected===i} onClick={() => select(i)}
        onPointerDown={e => {
          if (!e.isPrimary || e.button!==0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current={id:e.pointerId,x:e.clientX,y:e.clientY,origin:points[i]};
        }}
        onLostPointerCapture={() => {drag.current=null;}}
        onPointerMove={e => {
          const start=drag.current;
          if(start?.id===e.pointerId) shift(i,start.origin,e.clientX-start.x,e.clientY-start.y);
        }}
        onKeyDown={e => {
          const delta={ArrowLeft:[-16,0],ArrowRight:[16,0],ArrowDown:[0,16],ArrowUp:[0,-16]}[e.key];
          if(delta){e.preventDefault();shift(i,points[i],...delta);}
        }}>
        {title}<code>{name}</code>
      </button>)}
    </div>
  </>;
}

export function OrderMap() {
  const [selected, select] = useState(2);
  const [fixed, setFixed] = useState(false);
  const price = 2000;
  const free = fixed ? price >= 2000 : price > 2000;
  const total = free ? price : price + 250;
  const nodes = [
    ['Проверка заказа', 'total.test.ts', 'expect(total(2000)).toBe(2000)', 'Тест вызывает total и ожидает, что покупатель заплатит ровно 2 000 ₽.'],
    ['Итоговая сумма', 'total.ts', 'return freeShipping(price) ? price : price + 250;', 'Функция total запрашивает правило доставки. Если оно возвращает false, к цене добавляется 250 ₽.'],
    ['Правило доставки', 'rules.ts', fixed ? 'return price >= 2000;' : 'return price > 2000;', fixed ? 'Теперь заказ ровно на 2 000 ₽ проходит проверку. Доставка бесплатная.' : 'Функция freeShipping исключает сам порог. При заказе ровно на 2 000 ₽ доставка становится платной.'],
  ];
  const [,file,code,description] = nodes[selected];
  return <section id="inspect" className="orderMap" aria-labelledby="orderTitle">
    <h2 id="orderTitle">Откуда взялись 250 ₽<span>?</span></h2>
    <p>Перетаскивайте карточки или нажмите на файл, чтобы увидеть его код.</p>
    <div className="orderBoard">
      <CallCanvas nodes={nodes} selected={selected} select={select} />
      <div className="orderDetail" aria-live="polite">
        <small>shipping/{file}</small>
        <code>{code}</code>
        <p>{description}</p>
        <div><strong>{free ? 'Тест прошёл' : 'Тест упал'} · К оплате {total.toLocaleString('ru-RU')} ₽</strong>
          <button onClick={() => {setFixed(!fixed); select(2);}}>{fixed ? 'Вернуть исходное условие' : 'Заменить > на >='}</button>
        </div>
      </div>
    </div>
  </section>;
}
