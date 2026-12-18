// Accept Vietnamese thousands separators without treating an unreadable cell as zero.
function readNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  let s = value.trim().replace(/\s*(?:vnd|đ|₫)$/iu, '').trim();
  if (/^\d{1,3}(?:[.,\s]\d{3})+(?:[.,]\d{1,2})?$/.test(s))
    s = s.replace(/[.,\s](?=\d{3}(?:[.,\s]|$))/g, '');
  if (!/^\d+(?:[.,]\d+)?$/.test(s)) return null;
  const n = Number(s.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function validDate(value) {
  const parts = String(value || '').trim().split(/[./-]/);
  if (parts.length !== 3 || !parts.every(p => /^\d+$/.test(p))) return false;
  let [d,m,y] = parts.map(Number);
  if (parts[0].length === 4) [d,y] = [y,d];
  if (y<100) y+=2000;
  const date = new Date(Date.UTC(y,m-1,d));
  return y>=1900 && y<=2100 && date.getUTCFullYear()===y && date.getUTCMonth()+1===m && date.getUTCDate()===d;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  const models = ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.6-flash'];
  let model = models[0];

  if (!apiKey) {
    return res.status(500).json({
      error: 'Server chưa cấu hình GEMINI_API_KEY trong Environment Variables trên Vercel.'
    });
  }

  try {
    const { base64, mediaType, retry, details } = req.body || {};
    const orderedModels = retry ? [...models.slice(1), models[0]] : models;
    console.info('[OCR] request started', { bytes: typeof base64 === 'string' ? base64.length : 0, retry: retry === true });
    if (!base64 || !mediaType) {
      return res.status(400).json({ error: 'Thiếu dữ liệu ảnh (base64 hoặc mediaType).' });
    }

    const systemPrompt = `Bạn là hệ thống OCR trích xuất dữ liệu hóa đơn / phiếu giao hàng tiếng Việt.
QUY TẮC BẮT BUỘC:
1. CHỈ trả về duy nhất MỘT object JSON hợp lệ (bắt đầu bằng { và kết thúc bằng }).
2. KHÔNG viết lời giải thích, lời chào, hay khối markdown \`\`\` nào.
3. Cấu trúc object:
{
  "supplier": {"name": "tên người bán / nhà cung cấp", "address": "địa chỉ người bán", "taxCode": "mã số thuế người bán", "phone": "số điện thoại người bán"},
  "customer": "tên người mua / khách hàng",
  "date": "DD/MM/YYYY",
  "invoiceTotal": 0,
  "items": [{"date": "DD/MM/YYYY", "name": "Tên sản phẩm", "unit": "ĐVT", "qty": null, "price": null, "amount": null, "uncertain": false}]
}
4. Trường nào không đọc được thì để "" (chuỗi rỗng). "date" trong từng item để "" nếu trùng ngày hóa đơn.
5. Giá trị số (qty, price, amount) là số thuần, không có dấu chấm/phẩy ngăn cách nghìn và không có ký hiệu tiền tệ.
6. Không đưa dòng tổng cộng, thuế, chiết khấu vào "items".
7. Đọc từng hàng theo STT, đối chiếu đúng cột số lượng, đơn giá, thành tiền; bỏ dấu tick và đường gạch chéo. Không bỏ hàng có chữ viết tay.
8. invoiceTotal là tổng ghi trên giấy, không phải tổng tự tính. Nếu không đọc được để null. Đọc chính xác số liệu trên giấy; việc kiểm tra phép tính sẽ do máy chủ thực hiện. Không tự sửa số rõ ràng để ép khớp tổng.
9. Giữ nguyên tên hàng, quy cách, đơn vị và ngày ở cuối phiếu; không bịa thông tin.
10. Chuẩn hóa tên thương hiệu bánh kẹo khi nhận diện chắc chắn: Dynamite, Nabati (không phải Habati), Chupa Chups, ChocoPie, Oishi, Bento, Milo, Yomost, Lay's, Poca. Viết hoa đúng tên thương hiệu, sửa 'phomai' thành 'phô mai'. Không thêm hãng, vị, trọng lượng hoặc quy cách không nhìn thấy; khi không chắc giữ chữ đọc được và đánh dấu uncertain=true cho dòng đó.
11. Các ảnh bổ sung là vùng phóng to của CÙNG MỘT phiếu. Chỉ chép mỗi dòng một lần, giữ cả các dòng trùng tên có STT khác. Bỏ qua chữ hằn từ mặt sau, phiếu bên cạnh và hàng trống có số in sẵn. Đọc ngày ở góc dưới bên phải, phân biệt số 7 có nét gạch với 1. Kiểm tra tổng với số tiền bằng chữ.
12. Cách ghi thường gặp nếu khớp nét chữ: Xúc xích d² Vissan = Xúc xích dinh dưỡng Vissan, CGHL, Blasto, Magic, Custas, Alpenliebe, Ichi, bánh gạo An, BON gà. Phân biệt lốc/bịch/thùng, vị dâu/cam, chà bông/tảo và số g/ml. Không suy ra sản phẩm chỉ từ giá.
13. Với số tiền VND, dấu chấm/phẩy ngăn nghìn, nét tắt ba số 0 có thể giống chữ m. Soát từng hàng ngang, nhất là cột SL. Trường số không đọc được trả null, không mặc định SL=1. Đọc riêng thành tiền và tổng từ giấy, không tính thay.`;

    const userPrompt = `Hãy đọc ảnh hóa đơn này và trích xuất thông tin người bán, người mua, ngày hóa đơn và TOÀN BỘ các dòng sản phẩm/dịch vụ theo đúng cấu trúc object JSON đã quy định.
Nếu thiếu đơn giá, để price là null. Chỉ trả về object JSON thuần.`;

    const crops = Array.isArray(details) ? details.slice(0,2).filter(x =>
      typeof x === 'string' && x.length < 900000 && /^[A-Za-z0-9+/]+=*$/.test(x)) : [];
    const payload = {
      system_instruction: { parts: [{ text: systemPrompt }] },
      contents: [{
        parts: [
          { text: userPrompt },
          { inline_data: { mime_type: mediaType, data: base64 } },
          ...crops.map(data => ({ inline_data: { mime_type: 'image/jpeg', data } }))
        ]
      }],
      generationConfig: {
        temperature: 0,
        maxOutputTokens: 4096,
        responseMimeType: 'application/json'
      }
    };

    function inspect(data, model) {
      const rawText = data?.candidates?.[0]?.content?.parts?.filter(p => !p.thought).map((p) => p.text || '').join('') || '';
      const cleaned = rawText.replace(/```json|```/gi, '').trim();

      let parsed = null;
      try {
        parsed = JSON.parse(cleaned);
      } catch (_) {
        const iObj = cleaned.indexOf('{');
        const iArr = cleaned.indexOf('[');
        let start, end;
        if (iArr !== -1 && (iObj === -1 || iArr < iObj)) {
          start = iArr;
          end = cleaned.lastIndexOf(']');
        } else if (iObj !== -1) {
          start = iObj;
          end = cleaned.lastIndexOf('}');
        }
        if (start !== undefined && end > start) {
          try {
            parsed = JSON.parse(cleaned.slice(start, end + 1));
          } catch (_) {}
        }
      }

      if (!parsed || typeof parsed !== 'object') {
        return null;
      }

      const warnings = [];
      if (Array.isArray(parsed)) parsed = {items: parsed};
      const {items} = parsed;
      if (!Array.isArray(items) || !items.length || items.some(it => !it || typeof it !== 'object' || Array.isArray(it))) return null;
      let sum = 0, complete = true, errors = 0;
      parsed.invoiceTotal = readNumber(parsed.invoiceTotal);
      for (const [i, it] of items.entries()) {
        const warn = message => warnings.push('Dòng ' + (i+1) + ': ' + message);
        if (!String(it.name || '').trim()) warn('thiếu tên hàng');
        if (!String(it.unit || '').trim()) warn('thiếu đơn vị tính');
        if (it.uncertain === true) warn('chữ viết chưa rõ, đối chiếu ảnh gốc');
        for (const key of ['qty','price','amount']) it[key] = readNumber(it[key]);
        if (it.qty == null && it.amount > 0 && it.price > 0 && Number.isSafeInteger(it.amount / it.price)) {
          it.qty = it.amount / it.price;
          warn('số lượng suy từ thành tiền và đơn giá');
        }
        if (it.price == null && it.qty > 0 && it.amount > 0 && Number.isSafeInteger(it.amount / it.qty)) {
          it.price = it.amount / it.qty;
          warn('đơn giá suy từ thành tiền và số lượng');
        }
        if (!(it.qty > 0) || it.price == null || it.price < 0) {
          errors++; complete = false; warn('thiếu hoặc sai số lượng, đơn giá');
          continue;
        }
        const calc = Math.round(it.qty * it.price * 100) / 100;
        sum += calc;
        if (it.amount == null) warn('không đọc được thành tiền');
        else if (calc !== it.amount) {
          errors++; warn('số lượng × đơn giá khác thành tiền trên phiếu');
        }
      }
      const knownTotal = parsed.invoiceTotal > 0;
      if (!knownTotal) warnings.push('Không đọc được tổng ghi trên hóa đơn');
      else if (complete && sum !== parsed.invoiceTotal)
        warnings.push('Tổng tính được ' + sum + ' khác tổng trên phiếu ' + parsed.invoiceTotal);
      if (!items.every(it => validDate(it.date || parsed.date))) warnings.push('Cần kiểm tra ngày hóa đơn');
      const balanced = complete && knownTotal && sum === parsed.invoiceTotal && !errors;
      const rank = balanced ? 0 : (complete && !errors && !knownTotal ? 1 : 2);
      return { data: parsed, model, warnings, count: items.length, rank };
    }

    let best = null;
    let response;
    let data = {};
    let lastStatus = 503;
    let lastMessage = 'Gemini đang quá tải';
    const retryable = new Set([408, 429, 500, 502, 503, 504, 404]);
    const deadline = Date.now() + 40000;

    for (const candidate of orderedModels) {
      model = candidate;
      const remaining = deadline - Date.now();
      if (remaining < 2000) break;
      const controller = new AbortController();
      let timer;
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      response = undefined;
      data = {};
      const started = Date.now();
      try {
        const result = await Promise.race([
          (async () => {
            const upstream = await fetch(url, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
              body: JSON.stringify(payload),
              signal: controller.signal
            });
            return { upstream, json: await upstream.json() };
          })(),
          new Promise((_, reject) => {
            timer = setTimeout(() => { controller.abort(); reject(new Error('OCR_TIMEOUT')); }, Math.min(model === models[0] ? 12000 : 13000, remaining - 500));
          })
        ]);
        response = result.upstream;
        data = result.json;
        console.info('[OCR] upstream', { model, status: response.status, ms: Date.now() - started });
        if (response.ok) {
          const checked = inspect(data, model);
          if (checked) {
            if (!best || checked.rank < best.rank ||
                (checked.rank === best.rank && checked.count >= best.count &&
                 checked.warnings.length < best.warnings.length)) best = checked;
            if (!best.warnings.length) break;
            // Re-read ambiguous slips without feeding the first answer back to the model.
            payload.contents[0].parts[0].text = userPrompt + ' Đọc lại độc lập từng STT, ngày cuối phiếu, tên và các cột số vì lần đọc trước có chỗ chưa rõ.';
          }
        }
        lastStatus = response.ok ? 502 : response.status;
        lastMessage = data?.error?.message || 'Gemini không trả về dữ liệu OCR';
        if (!retryable.has(lastStatus) && !(lastStatus === 400 && /thinking/i.test(lastMessage))) {
          if (best) break;
          return res.status(lastStatus).json({ error: `Gemini API lỗi: ${lastMessage}` });
        }
        response = undefined;
      } catch (err) {
        response = undefined;
        lastStatus = err.message === 'OCR_TIMEOUT' || err.name === 'AbortError' ? 504 : 503;
        lastMessage = lastStatus === 504 ? 'Gemini phản hồi quá chậm' : 'Không kết nối được Gemini';
        console.warn('[OCR] upstream failure', { model, status: lastStatus, ms: Date.now() - started });
      } finally {
        clearTimeout(timer);
      }
    }

    if (best) {
      console.info('[OCR] completed', { model: best.model, rows: best.count, warnings: best.warnings.length });
      return res.status(200).json({ data: best.data, model: best.model, warnings: best.warnings });
    }
    {
      return res.status(lastStatus === 404 || lastStatus === 400 ? 503 : lastStatus).json({
        error: `Gemini chưa thể quét ảnh (${lastStatus}): ${lastMessage}`
      });
    }


  } catch (err) {
    return res.status(500).json({ error: err.message || 'Lỗi xử lý phía server' });
  }
}
