# Mongol CC Mobile (iOS & Android — Expo SDK 58)

Chrome extension-ийн **бүх видеонд realtime орчуулга хийх** онцлогийг Android болон iPhone дээр бүрэн авчирсан бие даасан мобайл апп.

## Үндсэн боломжууд
- **Хөтөч (Realtime WebView):** YouTube, TED, Khan Academy, Vimeo болон бусад **дурын HTML5 видео сайтыг** апп дотроо нээхэд:
  - YouTube хадмалыг **хэрэглэгчийн утасны өөрийн IP-аар** шууд татна (`YOUTUBE_SERVER_RESTRICTED` алдаа гарахгүй).
  - Бусад сайтын `<video><track>` хадмалыг автоматаар барьж авна.
  - Тухайн сайтын тоглуулагчийн DOM дээр гарч буй амьд хадмалыг ч realtime орчуулах нөөц горимтой.
  - Монгол хадмалыг видеоны дээр шууд (бүтэн дэлгэц дээр ч) харуулна.
- **Тоглуулагч (`expo-video`):** Локал видео (`MP4/MKV/WebM`) эсвэл шууд URL + `SRT / VTT / TTML / JSON3 / YouTube transcript` наах/сонгох, мөр дээр дарж шилжих, `.srt` / `.vtt` export хийж хуваалцах.
- **Бүртгэл & Төлбөр:** Одоогийн **Supabase `smart-handler`** API-тай шууд холбогдоно (6 оронтой имэйл OTP, `expo-secure-store` 14 хоногийн session, 2 төхөөрөмж / Lease Lock «Энд үргэлжлүүлэх», 72ц + 90м туршилт, 1/3 сарын багц, Referral `+7/+7`).

## Утсан дээр шууд турших (Expo Go)
1. Android / iPhone дээр **Expo Go** апп суулгана.
2. Компьютер дээрээ:
   ```bash
   cd "c:\Users\PC\Documents\code project\mongol-cc-mobile"
   npx expo start
   ```
3. Гарч ирэх QR кодыг утасныхаа камераар (iPhone) эсвэл Expo Go-оор (Android) уншуулахад шууд асна.

## Store / APK гаргах (дараагийн алхам)
```bash
npx eas-cli@latest login
npx eas-cli@latest init
npx eas-cli@latest build --platform android
npx eas-cli@latest build --platform ios
```
