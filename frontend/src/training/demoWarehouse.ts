/**
 * レッスンで共通のデモ倉庫（ロケーションと、最初から置いてある在庫）。
 * 常温の棚 6 区画、冷蔵 4 区画、入荷場 3 区画、出荷場 3 区画。
 */
import type { DemoLocation, SimStock } from './types'

export const demoLocations: DemoLocation[] = []
{
  let id = 1
  const add = (zone: string, codes: string[]) => codes.forEach((code) => demoLocations.push({ id: id++, code, zone }))
  add('RCV', ['RCV-01', 'RCV-02', 'RCV-03'])
  add('SHP', ['SHP-01', 'SHP-02', 'SHP-03'])
  add('常温A', ['A-01-01', 'A-01-02', 'A-02-01', 'A-02-02', 'A-03-01', 'A-03-02'])
  add('冷蔵', ['C-01-01', 'C-01-02', 'C-02-01', 'C-02-02'])
}

/** 最初から置いてある在庫（倉庫が空っぽに見えないように） */
export const baseStock: SimStock[] = [
  { code: 'A-01-01', itemCode: 'ITM-0001', itemName: 'ミネラルウォーター 500ml', unit: '箱', quantity: 80, allocatedQty: 0 },
  { code: 'A-02-01', itemCode: 'ITM-0002', itemName: 'コピー用紙 A4', unit: '箱', quantity: 60, allocatedQty: 0 },
  { code: 'A-02-02', itemCode: 'ITM-0005', itemName: '付箋 75mm', unit: '箱', quantity: 30, allocatedQty: 0 },
  { code: 'C-01-01', itemCode: 'ITM-0004', itemName: 'ヨーグルト 400g', unit: '箱', quantity: 100, allocatedQty: 0 },
]
