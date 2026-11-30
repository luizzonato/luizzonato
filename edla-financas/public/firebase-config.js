// Dados públicos do app web no Firebase (não são segredo; a segurança está na verificação do servidor).
export const firebaseConfig = {
  apiKey: 'AIzaSyA2c8JoAsaxv-g52okrPSgBEuN8o83CkbU',
  // Mesmo endereço do app (o Worker repassa /__/auth ao Firebase): o Safari não bloqueia o login.
  authDomain: location.host,
  projectId: 'edila-financas',
};
