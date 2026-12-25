import React, { useState } from 'react';
import './order-map.css';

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
  return <section className="orderMap" aria-labelledby="orderTitle">
    <h2 id="orderTitle">Откуда взялись 250 ₽<span>?</span></h2>
    <p>Выберите файл на схеме и проследите, как тест связан с ценой доставки.</p>
    <div className="orderBoard">
      <div className="orderPath">
        {nodes.map(([title,name],i) => <button key={name} aria-pressed={selected === i} onClick={() => select(i)}>
          {title}<code>{name}</code>
        </button>)}
      </div>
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
