# 2027 Vision Board

Telefonda kullanılmak üzere tasarlanmış, Türkçe bir vision board (hayal panosu) uygulaması.

- Unsplash'te görsel arama ve dokunarak panoya ekleme
- Galeriden kendi fotoğrafını yükleme
- Parmakla taşıma, iki parmakla büyütme ve döndürme
- Yazı / hedef kutuları
- Arka plan rengi ve yumuşak geçişler
- Panoyu PNG olarak indirme
- Çalışmanın tarayıcıda otomatik kaydedilmesi

Derleme adımı yoktur: düz HTML, CSS ve JavaScript. Unsplash anahtarı yalnızca
Vercel sunucu fonksiyonunda (`api/unsplash.js`) durur, sayfaya hiç inmez.

## Dosyalar

| Dosya | Görevi |
| --- | --- |
| `index.html` | Sayfa yapısı |
| `styles.css` | Tasarım (pastel renkler, mobil öncelikli) |
| `app.js` | Uygulamanın tamamı |
| `api/unsplash.js` | Unsplash araması ve indirme bildirimi için sunucu fonksiyonu |
| `vercel.json` | Güvenlik başlıkları |

---

## 1. Vercel'e yükleme (Node.js gerekmez)

Vercel, projeyi bir GitHub deposundan alır. Bilgisayara bir şey kurmadan:

1. **GitHub hesabı aç** (yoksa): <https://github.com/signup>
2. **Yeni depo oluştur:** <https://github.com/new>
   - Ad: örneğin `vision-board`
   - "Public" ya da "Private" seçebilirsin (ikisi de olur)
   - "Create repository" düğmesine bas
3. Açılan sayfada **"uploading an existing file"** bağlantısına tıkla.
4. Bu klasördeki **tüm dosyaları ve `api` klasörünü** sürükleyip bırak:
   `index.html`, `styles.css`, `app.js`, `vercel.json`, `README.md`, `.gitignore` ve `api/unsplash.js`.
   > `api` klasörünün de yüklendiğinden emin ol; sunucu fonksiyonu orada.
5. Alttaki **"Commit changes"** düğmesine bas.
6. **Vercel hesabı aç:** <https://vercel.com/signup> → "Continue with GitHub".
7. Vercel panelinde **"Add New… → Project"** → GitHub deposunu seç → **"Import"**.
8. Ayarları değiştirmeden **"Deploy"** düğmesine bas.
   Framework Preset "Other" kalabilir; Build Command ve Output Directory boş kalmalı.
9. Birkaç saniye sonra siten `https://<proje-adı>.vercel.app` adresinde yayında olur.

Daha sonra bir dosyayı değiştirmek istersen GitHub'da dosyayı açıp kalem simgesiyle düzenlemen
ya da yeniden yüklemen yeterli; Vercel siteyi kendiliğinden günceller.

## 2. Unsplash anahtarını ekleme

1. <https://unsplash.com/join> adresinden Unsplash hesabı aç.
2. <https://unsplash.com/oauth/applications> → **"New Application"**.
3. Kuralları onayla, uygulamaya ad ver: **`hayal_panosu`**
   > Bu ad `app.js` içindeki `UNSPLASH_APP_NAME` ile aynı olmalı (atıf bağlantılarındaki
   > `utm_source` değeri). Farklı bir ad seçersen `app.js` içinde de değiştir.
4. Uygulama sayfasındaki **Access Key** değerini kopyala.
   (Secret Key gerekmez; onu hiçbir yere yazma.)
5. Vercel'de projeni aç → **Settings → Environment Variables**:
   - Key: `UNSPLASH_ACCESS_KEY`
   - Value: kopyaladığın Access Key
   - Environments: Production, Preview, Development (hepsi)
   - **Save**
6. **Deployments** sekmesi → en üstteki dağıtımın "⋯" menüsü → **Redeploy**.
   (Ortam değişkeni yalnızca yeni dağıtımlarda geçerli olur.)

Anahtar eklenmeden önce uygulamanın geri kalanı çalışır; yalnızca görsel aramada
"Görsel arama henüz hazır değil" yazar.

## 3. Unsplash "Production" başvurusu (herkese açık yayın için)

Yeni Unsplash uygulamaları **Demo** modundadır: **saatte 50 istek** sınırı vardır.
Aynı aramalar Vercel önbelleğinden geldiği için bu sınır biraz geç dolar, ama herkese açık bir
site için yeterli değildir. Siteyi paylaşmadan önce:

1. Unsplash uygulama sayfasında **"Apply for Production"** düğmesine bas.
2. Başvuruda istenenler; uygulama bunların hepsini zaten yapıyor:
   - **Hotlinking:** Görseller Unsplash'in verdiği adreslerden gösterilir.
   - **İndirme bildirimi:** Görsel panoya eklenince `download_location` tetiklenir
     (`api/unsplash.js`, POST).
   - **Atıf:** Fotoğrafçının adı ve Unsplash, ikisi de bağlantılı ve `utm_source` /
     `utm_medium=referral` ekli olarak gösterilir: arama sonuçlarında her görselin altında,
     panoda seçili görselin üstünde ve menüdeki "Görsel kaynakları" listesinde.
   - Uygulama adı / açıklaması Unsplash'i taklit etmemeli.
3. Başvuruya bu üç yerin **ekran görüntülerini** ekle.

Onaylanınca sınır saatte 5000 isteğe çıkar.

---

## Bilgisayarda deneme (isteğe bağlı)

- `index.html` dosyasını çift tıklayarak açabilirsin. Görsel arama hariç her şey çalışır.
- Örnek içerikle açmak için adresin sonuna `?demo` ekle. Deneme modu kayıtlı panona dokunmaz.
- Deneme modunda ek parametreler (yalnızca test için):
  - `?demo&sheet=text`, `&sheet=background`, `&sheet=search` (sahte sonuçlarla),
    `&sheet=credits`, `&sheet=export`: ilgili paneli açık getirir
  - `?demo&uploadtest`: büyük bir sahte fotoğrafı yükleme akışından geçirir
- Görsel aramayı da bilgisayarda denemek için Node.js ve Vercel CLI gerekir:
  ```
  npm i -g vercel
  vercel dev
  ```
  Ortam değişkenini `.env.local` dosyasına `UNSPLASH_ACCESS_KEY=...` olarak yaz.
  Bu dosya `.gitignore` sayesinde GitHub'a gitmez.

## Veriler nerede tutulur?

Her şey **kullanıcının kendi tarayıcısında** tutulur; sunucuya pano ya da fotoğraf gönderilmez.

- Pano bilgisi (konumlar, yazılar, arka plan): `localStorage`
- Yüklenen fotoğraflar (küçültülmüş): `IndexedDB`

Tarayıcı verileri silinirse pano da silinir. iPhone'da Safari, siteye 7 gün hiç girilmezse
verileri silebilir; panoyu saklamanın en güvenli yolu PNG olarak indirmektir.

## Bilinen sınırlamalar

- Her tarayıcıda tek pano vardır; pano cihazlar arasında taşınmaz.
- Panodaki öğeler dokunma ve fare için tasarlandı; klavyeyle taşınamaz.
- Bazı Android telefonlarda HEIC biçimindeki fotoğraflar açılmayabilir (uygulama uyarı verir).
- Instagram gibi uygulamaların içindeki tarayıcılarda indirme düğmesi çalışmayabilir;
  önizleme görseline basılı tutarak kaydetmek bu durumda da işe yarar.

## Yayından önce telefonda denenecekler

- [ ] Tek parmakla taşıma, iki parmakla büyütme/döndürme, köşe tutamacı
- [ ] Yazı eklerken klavye açıldığında panelin klavyenin üstünde kalması
- [ ] Fotoğraf yükleyip sayfayı yenileyince fotoğrafın geri gelmesi
- [ ] Unsplash'ten görsel ekleyip PNG indirme (görsel çıktıda görünüyor mu?)
- [ ] iPhone: "Kaydet ya da paylaş" → "Resmi Kaydet"; Android: galeriye kaydetme
