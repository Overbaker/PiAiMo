// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { pick } from '../i18n.js';

const zh = {
  info: '视图信息', hideInfo: '收起视图信息', menu: '截图操作',
  restore: '在 Rhino 中恢复视角', select: '在宿主里选中',
  showOutlines: '显示对象轮廓', hideOutlines: '隐藏对象轮廓',
  noObjects: '未选中对象', objects: (n: number) => `${n} 个对象`, more: (n: number) => `还有 ${n} 个`,
  emptyHint: '截图前先在 Rhino 里选中对象，就能在图上圈选到具体对象',
  loading: '正在读取视图信息…', failed: '无法读取视图信息', retry: '重试',
  disconnected: '截图来源的文档或设备未连接，请连接并打开原文档', unavailable: '此截图无法恢复到原文档',
  location: '相机位置', target: '相机目标', up: '向上方向', lens: '镜头（毫米）',
  host: '宿主版本', adapter: '适配器版本', captureId: '截图 ID', trigger: '截图方式', unknownUnits: '单位未知',
  projections: { Parallel: '平行', Perspective: '透视', TwoPointPerspective: '两点透视' },
  units: { None: '无单位', Microns: '微米', Millimeters: '毫米', Centimeters: '厘米', Decimeters: '分米', Meters: '米', Kilometers: '千米', Inches: '英寸', Feet: '英尺', Yards: '码', Miles: '英里', Nanometers: '纳米', Angstroms: '埃', Microinches: '微英寸', Mils: '密耳', PrinterPoints: '点', PrinterPicas: '派卡', NauticalMiles: '海里', AstronomicalUnits: '天文单位', LightYears: '光年', Parsecs: '秒差距', CustomUnits: '自定义单位' },
  triggers: { command: '命令', toolbar: '工具栏', alias: '别名', clipboard_hook: '剪贴板', web: '网页', hotkey: '快捷键' },
};
const en: typeof zh = {
  info: 'View information', hideInfo: 'Hide view information', menu: 'Capture actions',
  restore: 'Restore view in Rhino', select: 'Select in host',
  showOutlines: 'Show object outlines', hideOutlines: 'Hide object outlines',
  noObjects: 'No objects selected', objects: n => `${n} ${n === 1 ? 'object' : 'objects'}`, more: n => `${n} more`,
  emptyHint: 'Select objects in Rhino before capturing to circle specific objects in the image.',
  loading: 'Loading view information…', failed: 'Could not load view information', retry: 'Retry',
  disconnected: 'The source document or device is disconnected; connect and open the original document', unavailable: 'This capture cannot be restored to its original document',
  location: 'Camera location', target: 'Camera target', up: 'Camera up', lens: 'Lens (mm)',
  host: 'Host version', adapter: 'Adapter version', captureId: 'Capture ID', trigger: 'Capture method', unknownUnits: 'Unknown units',
  projections: { Parallel: 'Parallel', Perspective: 'Perspective', TwoPointPerspective: 'Two-point perspective' },
  units: { None: 'Unitless', Microns: 'Microns', Millimeters: 'Millimeters', Centimeters: 'Centimeters', Decimeters: 'Decimeters', Meters: 'Meters', Kilometers: 'Kilometers', Inches: 'Inches', Feet: 'Feet', Yards: 'Yards', Miles: 'Miles', Nanometers: 'Nanometers', Angstroms: 'Angstroms', Microinches: 'Microinches', Mils: 'Mils', PrinterPoints: 'Points', PrinterPicas: 'Picas', NauticalMiles: 'Nautical miles', AstronomicalUnits: 'Astronomical units', LightYears: 'Light years', Parsecs: 'Parsecs', CustomUnits: 'Custom units' },
  triggers: { command: 'Command', toolbar: 'Toolbar', alias: 'Alias', clipboard_hook: 'Clipboard', web: 'Web', hotkey: 'Hotkey' },
};
export const captureInfoText = pick<typeof zh>({ zh, en });
export const captureInfoTextByLocale = { zh, en };
