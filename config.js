// The Web app URL of the Apps Script attached to the Baby Log sheet (ends in /exec).
// It is not a secret: every request still needs a device key.
window.BABYLOG_CONFIG = {
  apiUrl: 'https://script.google.com/macros/s/AKfycbycc35j21fZ9zRuMaQMz1JtTQF8ILsuBMCufeQWwJrDAamt1zgomue7aMbNPCN3UpJf/exec',
  // Where the camera auth gate is reached (your Cloudflare tunnel hostname).
  // Not a secret. Leave empty to hide the camera. See camera/README.md.
  cameraUrl: 'https://nanit.d11l.pro'
};
