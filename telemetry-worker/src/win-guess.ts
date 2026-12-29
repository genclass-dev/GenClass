// What a page's address says just happened to whoever lands on it: a purchase, a sign-up, a form or a booking sent.
// Pure. A guess is only ever a question to the app's owner (wins.ts guessWins), never a number, and feeds no decision.
//
// - It reads words, not whole addresses: the end of the address has to say that something is done ("thank-you",
//   "sent", "confirmation"), and the words around it say what ("order", "appointment"). English, French, German,
//   Spanish, Portuguese, Italian and Dutch.
// - A wrong question costs more trust than a missing one: a list ("/orders/completed"), a step of the product
//   ("/lesson/complete") and anything in NOT are never asked about.
// - Measured on page lists written without sight of these rules: test/win-guess.test.ts.

export type GuessKind = "purchase" | "signup" | "form";

const words = (s: string): Set<string> => new Set(s.trim().split(/\s+/));

/** Anywhere in the address: whatever its end says, nothing good happened there. */
const NOT = words(`
  fail failed failure error errors cancel canceled cancelled cancellation declined rejected expired denied login signin logout signout password
  passwords reset forgot recover recovery unsubscribe unsubscribed optout deleted delete deactivated refund refunded returns redeem redeemed already
  that when blog blogs journal magazine posts article articles news story stories customers testimonials docs doc documentation faq history
  tracking track admin preview edit example examples how
  echec echoue echouee annule annulee annulation erreur refuse refusee connexion deconnexion passe desinscription desabonnement desabonne suivi historique
  actualites temoignages remboursement
  fehler fehlgeschlagen abgebrochen storniert stornierung abgelehnt abmelden abgemeldet abmeldung passwort kennwort verlauf sendungsverfolgung
  fallido fallida fallo cancelado cancelada cancelacion rechazado rechazada contrasena baja historial seguimiento noticias testimonios
  falha falhou erro recusado recusada senha descadastro historico rastreio rastreamento noticias depoimentos
  errore fallito fallita annullato annullata rifiutato rifiutata disiscrizione cronologia tracciamento
  mislukt fout geannuleerd geweigerd wachtwoord uitschrijven afmelden geschiedenis`);
/** A folder of its own, but one word of a longer name is not ("post-a-job", "help-request-sent", "template-purchased"). */
const NOT_SEGMENT = words("post guide test help template templates");
/** Under one of these a bare "thank-you", "success" or "onboarding" is the name of what is sold, shown or connected. */
const SHELF = words(`
  collections category categories product-category products occasions gifts cards tags features solutions use-cases product services hr clients auth
  oauth connect deployments`);
const SHELVED = /^(?:thank-?you|thanks|onboarding|success)$/;
/** An app's own screens: only a purchase ends in one ("/settings/billing/success", not "/settings/forms/:id/thank-you-page"). */
const PANEL = words("settings dashboard manage einstellungen ajustes parametres configuracoes impostazioni instellingen");

const PURCHASE = words(`
  order orders checkout checkouts cart basket payment payments pay purchase purchases buy billing donate donation donations ticket tickets receipt plans
  pricing upgrade membership preorder stripe paypal give giving offers credits
  commande commandes paiement achat achats don dons panier facture billet billets billetterie
  bestellung bestellungen bestellen bestell zahlung bezahlung kauf spende spenden warenkorb kasse
  pedido pedidos compra compras pago pagos carrito donacion donativo entradas
  pagamento doacao carrinho ingresso ingressos
  ordine ordini acquisto acquisti carrello donazione biglietti
  bestelling bestellingen betaling aankoop winkelwagen winkelmand afrekenen donatie`);
/** A paid plan where the site sells one, a newsletter where it does not. */
const SUBSCRIPTION = words("subscribe subscription subscriptions abonnement abo suscripcion assinatura abbonamento");
const SIGNUP = words(`
  signup signups register registration account accounts join trial waitlist
  inscription compte registrierung registrieren konto registro cuenta cadastro conta registrazione registratie`);
/** What is registered for or ordered without an account or a payment: a form, whatever else the name says. */
const EVENT = words(`
  warranty garantie garantia garanzia prescription rezept receta ricetta
  event events webinar webinars workshop workshops conference class classes masterclass meetup training
  evenement evenements atelier conferencia evento eventos eventi veranstaltung veranstaltungen seminar seminare taller oficina corso evenement`);
const FORM = words(`
  contact quote quotes demo demos book booking bookings appointment appointments schedule reserve reservation reservations enquiry enquiries inquiry inquiries
  apply application applications consultation consultations rsvp newsletter form forms message request requests survey feedback referral
  devis rendez rdv demande candidature formulaire
  anfrage termin kontakt bewerbung buchung reservierung formular terminanfrage angebot
  cita solicitud contacto reserva presupuesto formulario consulta
  orcamento contato agendamento inscricao
  prenotazione richiesta contatti contatto preventivo appuntamento
  offerte afspraak reservering aanvraag sollicitatie`);

/** The end of an address: it was paid for. */
const PAID = words("paid purchased ordered upgraded paye payee achete bezahlt gekauft bestellt pagado pagada comprado pagato pagata betaald besteld");
/** ... or something was sent or booked. */
const SENT = words(`
  sent submitted received requested booked scheduled placed reserved
  envoye envoyee envoyes envoyees recu recue recus recues soumise reservee planifie planifiee
  gesendet abgesendet abgeschickt verschickt erhalten eingegangen gebucht angefragt
  enviado enviada recibido recibida solicitado solicitada agendado agendada reservado reservada
  recebido recebida
  inviato inviata ricevuto ricevuta prenotato prenotata inoltrata
  verzonden verstuurd ontvangen geboekt aangevraagd gereserveerd`);
/** ... or someone is in: with a name for an account this is a sign-up, which "registration-received" is not. */
const JOINED = words("registered subscribed joined enrolled inscrit inscrite inscrito inscrita iscritto iscritta ingeschreven aangemeld angemeldet registriert");
/** ... or it went through. */
const CONFIRMED = words(`
  confirmed confirme confirmee validee bestatigt bestaetigt confirmado confirmada confermato confermata bevestigd`);
const SUCCESS = words("success successful successfully succes reussi reussie erfolgreich erfolg exito exitoso exitosa sucesso successo riuscito gelukt geslaagd");
const CONFIRMATION = words("confirmation bestatigung bestaetigung confirmacion confirmacao conferma bevestiging");
/** ... or it is finished, which a lesson or a profile also is. */
const FINISHED = words(`
  done complete completed finish finished created
  termine terminee completee finalisee abgeschlossen fertig completado completada finalizado finalizada realizado realizada concluido concluida completato
  completata voltooid afgerond`);
/** Finished, sent or confirmed all day long inside a product. */
const PRODUCT = words(`
  email emails mail inbox profile lesson lessons course courses module quiz task tasks todo upload import export file files verification delivery shipment
  sync payout invoice invoices sms code link step chapter level build deploy message messages transfer`);

/** `thank-you` and its like: at the end of a name ("free-guide-thank-you"), or first and followed by what for. */
const THANKS = /(?:^|-)(?:thank-?you|thanks|thank|merci|vielen-dank|danke|dankeschon|muchas-gracias|gracias|obrigad[oa]|grazie|(?:hartelijk-)?dank-?(?:je|u|jewel|uwel)?|bedankt|remerciements?)$/;
const THANKS_FOR = /^(?:thank-?you|thanks|merci|vielen-dank|danke|muchas-gracias|gracias|obrigad[oa]|grazie|bedankt)-(?:page|seite|\d+|v\d+|for|pour|de|votre|beaucoup|fur|fuer|por|para|pela|pelo|per|voor)(?:-|$)/;
/** Names that say it whole. */
const SIGNED_UP = /^(?:welcome|onboarding|bienvenue|willkommen|bienvenid[oa]|benvenut[oa]|bem-vind[oa]|welkom|(?:please-)?(?:check|verify)-(?:your-)?(?:e-?mail|inbox))$/;
const ALL_SET = /^(?:you-?a?re-in|(?:you-?a?re-)?all-set|almost-(?:there|done)|(?:you-?a?re-)?on-the-list)$/;

/** Folders that say nothing: a language, a page builder's own. */
const NEUTRAL = /^(?:[a-z]{2}(?:-[a-z]{2})?|pages?|lp|landing|shop|store|site|public|web|home|index|app)$/;

/** Lower case, no accents, camelCase and glued words apart: "/OrderReceived.aspx" is "order-received". */
function parts(route: string): string[] {
  let r = route;
  try {
    r = decodeURIComponent(route);
  } catch {
    /* as it is */
  }
  return r
    .replace(/([a-z])([A-Z])/g, "$1-$2")
    .normalize("NFD")
    .replace(/\p{M}|['’]/gu, "")
    .toLowerCase()
    .split("/")
    .filter(Boolean)
    .map((s) =>
      s
        .replace(/\.(?:html?|php|aspx?|jsp)$/, "")
        .replace(/[\s_.+]+/g, "-")
        .replace(/(^|-)(sign|log)-(up|in|out)(?=-|$)/g, "$1$2$3")
        .replace(/(^|-)wait-list(?=-|$)/g, "$1waitlist")
        .replace(/(^|-)opt-out(?=-|$)/g, "$1optout")
        .replace(/(^|-)(order|checkout|payment|purchase|booking|signup|register|registration|form|message|reservation|appointment|donation)(success|completed?|confirmation|confirmed|received|done|sent)(?=-|$)/g, "$1$2-$3")
        .replace(/([a-z]{3})(best(?:a|ae)tigung)$/, "$1-$2")
        .replace(/^-+|-+$/g, ""),
    );
}

/** What the words are about, the nearest first; null when none says so. */
function areaOf(tokens: readonly string[], pays: boolean): GuessKind | null {
  if (tokens.some((t) => EVENT.has(t)) && !tokens.some((t) => PURCHASE.has(t))) return "form";
  for (const t of [...tokens].reverse()) {
    if (PURCHASE.has(t) || /^(?:bestell|kauf|zahlungs|spenden)/.test(t)) return "purchase";
    if (SUBSCRIPTION.has(t)) return pays ? "purchase" : "form";
    if (SIGNUP.has(t)) return "signup";
    if (FORM.has(t) || /(?:anfrage|termin|bewerbung|formular|aanvraag)$/.test(t)) return "form";
  }
  return null;
}

/**
 * What a page looks like it means, from its address alone; null when nothing says so. `shop`: the app has a cart or a
 * checkout, so a bare /thank-you is an order. `pays`: it has plans or a checkout, so a subscription is a paid one.
 */
export function guessKind(route: string, shop: boolean, pays = shop): GuessKind | null {
  const segs = parts(route);
  const isId = (s: string) => /^:|^\[/.test(s);
  // the id an order's own page ends in: /order-received/:id
  let id = false;
  while (segs.length && isId(segs[segs.length - 1]!)) id = !!segs.pop();
  const last = segs.pop();
  if (!last) return null;
  const has = (set: Set<string>) => (s: string) => s.split("-").some((t) => set.has(t));
  if ([...segs, last].some((s) => NOT_SEGMENT.has(s) || has(NOT)(s))) return null;
  if (SHELVED.test(last) && (SHELF.has(segs[segs.length - 1] ?? "") || segs.includes("integrations"))) return null;
  const above = segs.filter((s) => !isId(s)).reverse();
  const kind = meaning(last.split("-"), last, segs[segs.length - 1], above, id, shop, pays);
  return kind !== "purchase" && above.some(has(PANEL)) ? null : kind;
}

/** guessKind's answer for an address that is not ruled out: its last part, the part right before it, and those above, the nearest first. */
function meaning(tokens: string[], last: string, parent: string | undefined, above: readonly string[], id: boolean, shop: boolean, pays: boolean): GuessKind | null {
  const areas = above.map((s) => s.split("-"));
  /** What `own` words mean here, else the nearest part above that says something. */
  const area = (own: readonly string[]): GuessKind | null => {
    let k: GuessKind | null = null;
    for (const t of [own, ...areas]) if ((k = areaOf(t, pays))) break;
    // an event's own sign-up is a form, wherever in the address the event is named
    return k === "signup" && areas.some((a) => a.some((t) => EVENT.has(t))) ? "form" : k;
  };
  const plain = above.every((s) => NEUTRAL.test(s));
  const unnamed: GuessKind = shop ? "purchase" : "form";

  // the page a link in a letter opens is not the one right after signing up
  if (SIGNED_UP.test(last)) return id ? null : above.some((s) => /newsletter/.test(s)) ? "form" : "signup";
  if (ALL_SET.test(last)) return area([]) ?? "form";
  if (last === "finishorder") return "purchase";
  // an old order's receipt is opened again: /purchases/:id/receipt
  if (last === "receipt") return parent && /^:|^\[/.test(parent) ? null : "purchase";
  // where an embedded checkout comes back to
  if (last === "return") return /^(?:checkout|billing|payments?|stripe)$/.test(parent ?? "") ? "purchase" : null;
  if (THANKS.test(last) || THANKS_FOR.test(last)) {
    const own = last.replace(THANKS, "").split("-").filter(Boolean);
    return area(own) ?? (plain && (!own.length || THANKS_FOR.test(last)) ? unnamed : "form");
  }
  // "confirmation-de-commande"
  if (CONFIRMATION.has(tokens[0]!) && tokens.length > 1 && !/^(?:page|\d+)$/.test(tokens[1]!)) return areaOf(tokens.slice(1), pays);

  // "...-confirmation-page", "...-success-2"
  while (tokens.length > 1 && /^(?:page|seite|\d+|v\d+)$/.test(tokens[tokens.length - 1]!)) tokens.pop();
  const end = tokens.pop()!;
  const own = tokens;
  const did = PAID.has(end) || SENT.has(end) || JOINED.has(end) || CONFIRMED.has(end);
  if (!did && !SUCCESS.has(end) && !CONFIRMATION.has(end) && !FINISHED.has(end)) return null;
  if (own.length) {
    if (end === "sent" && own[own.length - 1] === "message") return "form";
    if (own.some((t) => PRODUCT.has(t)) && !own.some((t) => FORM.has(t))) return null;
    if (PAID.has(end)) return "purchase";
    const k = areaOf(own, pays);
    // an account is made, not sent: "registration-received" is a form
    if (k === "signup" && SENT.has(end)) return "form";
    if (k) return area(own);
    // an unknown thing that was sent, booked or confirmed is a form; "customer-success" and "profile-complete" are nothing
    return SUCCESS.has(end) || FINISHED.has(end) ? null : (area([]) ?? "form");
  }
  // the word alone: under a list it only filters it (/orders/completed, /appointments/confirmed)
  if (parent && (did || FINISHED.has(end)) && !/^(?:submitted|requested)$/.test(end) && /[sx]$/.test(parent) && !/^(?:rdv|rendez-vous|address)$/.test(parent)) return null;
  if (areas[0]?.some((t) => PRODUCT.has(t))) return null;
  if (PAID.has(end)) return "purchase";
  const k = area([]);
  if (k) return k === "signup" && SENT.has(end) ? "form" : k;
  if (plain && above.some((s) => /^(?:shop|store)$/.test(s)) && (SUCCESS.has(end) || CONFIRMATION.has(end))) return "purchase";
  if (plain) return !SENT.has(end) && !JOINED.has(end) && (shop || pays) ? "purchase" : "form";
  return FINISHED.has(end) ? null : "form";
}

/**
 * Texts that the pages worth a look have in them, and those that say what the app sells: to find them among more pages
 * than an answer has room for (rows.ts namedKeys). Wider than the rules, which still decide.
 */
export const TELLING: readonly string[] = [
  ...words(`
    thank merci dank gracias obrigad grazie success succes erfolg exito sucesso confirm bestatig bestaetig conferma bevestig complete finish done
    receiv sent submitted booked registered subscribed joined paid purchased ordered welcome onboarding bienven willkommen benvenut receipt return
    cart basket checkout panier warenkorb kasse carrito carrinho carrello winkelwagen pricing plans billing upgrade tarif preis`),
];

const SHOP = /^(?:cart|basket|bag|checkouts?|panier|warenkorb|kasse|carrito|carrinho|carrello|winkelwagen|winkelmand)$/;
const PAYS = /^(?:pricing|plans?|billing|upgrade|tarifs?|preise|precios|precos|prezzi|prijzen)$/;

/** Whether the app has a cart or a checkout, and whether it sells anything at all, from its pages. */
export function sellsOf(routes: readonly string[]): { shop: boolean; pays: boolean } {
  const all = routes.flatMap(parts);
  const shop = all.some((s) => SHOP.test(s));
  return { shop, pays: shop || all.some((s) => PAYS.test(s)) };
}
