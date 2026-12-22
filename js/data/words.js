// Common words, lowercase, most frequent first within each language. Used by the word rain and the sprint.

const EN = `the be to of and a in that have it for not on with he as you do at this but his by from they we say her she or an
will my one all would there their what so up out if about who get which go me when make can like time no just him know take
people into year your good some could them see other than then now look only come its over think also back after use two how
our work first well way even new want because any these give day most us find tell very still try hand call keep last long
great little own old right big high small large next early young few public bad same able ask need feel seem leave put mean
let begin help talk turn start show hear play run move live believe hold bring happen write sit stand lose pay meet include
continue set learn change lead understand watch follow stop create speak read allow add spend grow open walk win offer
remember love consider appear buy wait serve die send expect build stay fall cut reach kill remain suggest raise pass sell
require report decide pull world life school state family student group country problem part place case week company system
program question number night point home water room mother area money story fact month lot study book eye job word business
issue side kind head house service friend father power hour game line end member law car city name team minute idea kid body
information nothing ago ever never always often quite rather almost enough either though although while before during
against between through without under around within along among across behind beyond above below toward upon since until
whether another every each both many much more most such those where why here again once already perhaps maybe together
simple clear quick quiet bright strong light dark heavy early late ready sure real true false whole short sharp plain fresh
keyboard finger typing speed letter space shift enter return delete escape control option command screen cursor window
garden river mountain forest ocean island desert valley bridge street market kitchen table chair window door floor paper
pencil picture music dance silver golden purple orange yellow green winter summer spring autumn morning evening tonight
yesterday tomorrow sometimes anything everything something someone anyone everyone nobody answer reason result effect
figure history science nature language practice pattern rhythm balance journey moment memory season weather thunder
lightning whisper shadow crystal velvet marble copper lantern harbor meadow willow falcon sparrow badger rabbit turtle`;

const NB = `og i jeg det at en et den til er som på de med han av ikke der så var meg seg men ett har om vi min mitt ha hadde hun
nå over da ved fra du ut sin dem oss opp man kan hans hvor eller hva skal selv sjøl her alle vil bli ble blitt kunne inn når
være kom noen noe ville dere deres kun ja etter ned skulle denne for deg si sine sitt mot å meget hvorfor dette disse uten
hvordan ingen din ditt blir samme hvilken hvilke sånn inni mellom vår hver hvem vors hvis både bare enn fordi før mange også
slik vært begge siden henne hennes lang liten stor god ny gammel ung fin snill rask sakte tidlig sent glad trist varm kald
lys mørk tung lett hard myk ren åpen fri hel halv først sist neste forrige ofte aldri alltid kanskje nesten ganske veldig
sammen alene hjemme borte ute inne oppe nede dag natt uke måned år tid time minutt sekund morgen kveld helg mandag fredag
søndag sommer vinter høst vår sol regn snø vind vær sky hav fjord fjell skog elv innsjø strand øy dal vei gate bro by land
hus hjem rom dør vindu bord stol seng kjøkken stue hage bil buss tog båt sykkel fly skole jobb arbeid kontor butikk penger
bok avis brev ord språk navn tall spørsmål svar problem løsning grunn måte del sted plass side verden liv menneske folk
familie venn mor far søster bror barn gutt jente mann kvinne hund katt hest fugl fisk mat brød vann melk kaffe te eple
frokost lunsj middag kake hånd finger øye øre hode hjerte fot gå løpe sitte stå ligge sove spise drikke lese skrive snakke
høre se tenke tro vite kjenne føle like elske hjelpe spille leke lære bruke lage finne gi ta få komme reise bo leve åpne
lukke begynne slutte vente huske glemme kjøpe selge betale møte følge prøve trenge ønske håpe mene forstå forklare fortelle
tastatur tast bokstav mellomrom skjerm rask presis øvelse trening rytme tempo nivå poeng rekord tålmodig nøyaktig kjøreplan
kjærlighet øyeblikk bølge måne stjerne nordlys midnattssol hytte bål ski pølse vaffel brunost kvikklunsj søndagstur dugnad
utepils koselig årstid blåbær tyttebær bjørk gran furu elg rein rev ørn måke laks torsk sjø skjærgård brygge fyr tåke`;

const list = (s) => [...new Set(s.split(/\s+/).filter(Boolean))];

export const WORDS = { en: list(EN), nb: list(NB) };
