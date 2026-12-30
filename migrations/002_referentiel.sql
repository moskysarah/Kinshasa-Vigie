-- Référentiel initial. Les 24 communes sont officielles ; les coordonnées sont APPROXIMATIVES
-- et la liste des quartiers est PARTIELLE : à valider et compléter avec l'Hôtel de Ville.
INSERT INTO communes(nom, centre) SELECT n, ST_SetSRID(ST_MakePoint(lon,lat),4326) FROM (VALUES
 ('Bandalungwa',-4.345,15.283),('Barumbu',-4.314,15.326),('Bumbu',-4.370,15.296),('Gombe',-4.306,15.301),
 ('Kalamu',-4.347,15.318),('Kasa-Vubu',-4.342,15.305),('Kimbanseke',-4.445,15.395),('Kinshasa',-4.325,15.312),
 ('Kintambo',-4.327,15.272),('Kisenso',-4.409,15.342),('Lemba',-4.397,15.325),('Limete',-4.365,15.350),
 ('Lingwala',-4.320,15.298),('Makala',-4.380,15.307),('Maluku',-4.060,15.560),('Masina',-4.384,15.391),
 ('Matete',-4.387,15.351),('Mont-Ngafula',-4.455,15.255),('Ndjili',-4.409,15.377),('Ngaba',-4.381,15.317),
 ('Ngaliema',-4.372,15.243),('Ngiri-Ngiri',-4.357,15.298),('Nsele',-4.374,15.494),('Selembao',-4.383,15.284)) v(n,lat,lon);

-- Quartiers répartis en cercle autour du centre communal, faute de coordonnées officielles.
INSERT INTO quartiers(commune_id, nom, centre)
SELECT c.id, q.nom, ST_Translate(c.centre, r*cos(2*pi()*q.i/q.n), r*sin(2*pi()*q.i/q.n))
FROM (VALUES
 ('Bandalungwa',0.005,ARRAY['Bisengo','Makelele','Tshibangu','Lumumba','Adoula']),
 ('Barumbu',0.004,ARRAY['Bitshaku-Tshaku','Ndolo','Mozindo']),
 ('Bumbu',0.005,ARRAY['Mbandaka','Ubangi','Lokoro','Matadi']),
 ('Gombe',0.007,ARRAY['Golf','Commerce','Batetela','Gare','Croix-Rouge']),
 ('Kalamu',0.005,ARRAY['Matonge I','Matonge II','Yolo Nord I','Yolo Sud I','Kauka I']),
 ('Kasa-Vubu',0.004,ARRAY['Anciens Combattants','Assossa','Katanga','Salongo']),
 ('Kimbanseke',0.016,ARRAY['Kingasani','Mokali','Bikuku','Disasi','Nsanga']),
 ('Kinshasa',0.004,ARRAY['Aketi','Boyoma','Madimba','Mongala']),
 ('Kintambo',0.005,ARRAY['Itimbiri','Kilimani','Lisala','Nganda']),
 ('Kisenso',0.008,ARRAY['Kisenso Gare','Dingi-Dingi','Amba','Mission']),
 ('Lemba',0.007,ARRAY['Righini','Salongo','Livulu','Gombele','Echangeur']),
 ('Limete',0.009,ARRAY['Kingabwa','Mombele','Funa','Résidentiel','Industriel']),
 ('Lingwala',0.004,ARRAY['Lokole','Lufungula','Ngunda-Lokombe','Paka-Djuma']),
 ('Makala',0.005,ARRAY['Bagata','Bolima','Mabulu','Mfidi']),
 ('Maluku',0.030,ARRAY['Menkao','Kingakati','Mongata']),
 ('Masina',0.009,ARRAY['Sans Fil','Petro-Congo','Mapela','Abattoir']),
 ('Matete',0.005,ARRAY['Debonhomme','Lumumba','Mai-Ndombe','Maziba']),
 ('Mont-Ngafula',0.020,ARRAY['Kimwenza','Mama Yemo','Mitendi','Kindele','Matadi Kibala']),
 ('Ndjili',0.007,ARRAY['Quartier 1','Quartier 3','Quartier 7','Quartier 13']),
 ('Ngaba',0.004,ARRAY['Baobab','Bulambemba','Luyi','Mateba']),
 ('Ngaliema',0.014,ARRAY['Joli Parc','Binza Pigeon','Djelo Binza','Manenga','Kinsuka Pêcheur']),
 ('Ngiri-Ngiri',0.004,ARRAY['Diangenda','Elengesa','Saio','24 Novembre']),
 ('Nsele',0.022,ARRAY['Mikonga','Mpasa I','Bibwa','Pêcheur']),
 ('Selembao',0.007,ARRAY['Cité Verte','Badiadingi','Ngafani','Molende'])
) s(commune,r,noms) JOIN communes c ON c.nom=s.commune
CROSS JOIN LATERAL (SELECT nom, i, cardinality(s.noms) n FROM unnest(s.noms) WITH ORDINALITY u(nom,i)) q;
