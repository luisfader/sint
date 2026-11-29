# SINT · Sintetizador y grabador MIDI

Sintetizador polifónico que corre en el navegador. Conectás tu teclado MIDI por USB, elegís un sonido y grabás en MIDI multipista. No hay que instalar nada.

**Abrilo en:** https://luisfader.github.io/sint/

> Usá Chrome, Edge u Opera: son los navegadores que soportan Web MIDI. Sin teclado MIDI también podés tocar con el teclado de la compu o con el mouse.

## Instrumentos reales (General MIDI)
- Están los **128 instrumentos típicos de MIDI** (General MIDI) con muestras reales: pianos, guitarras, bajos, violines, orquesta, coros, metales, saxos, flautas, instrumentos étnicos y efectos.
- Hay **3 bancos de muestras** para elegir: FluidR3 (liviano), Musyng Kite (alta calidad) y FatBoy (cálido).
- **23 tipos de piano**:
  - de cola: de sala de concierto, íntimo, alta calidad y cálido
  - brillante y pop
  - CP-70
  - honky-tonk y de bar
  - Rhodes, Rhodes con trémolo y DX7
  - lo-fi, ambient y de cine
  - clavecín, clavinet, celesta y cajita de música
  - pianos sintetizados
- A los instrumentos reales se les puede aplicar todo el resto del sintetizador: filtro, envolventes, LFO y efectos.
- Los *program change* de tu teclado eligen el instrumento General MIDI con ese número, como en cualquier equipo MIDI.
- Al abrir un archivo .mid, cada pista suena con el instrumento que indica el archivo. Al exportar, se guarda el instrumento de cada pista.
- Las muestras se bajan de internet la primera vez que usás cada instrumento.

## Sintetizador
- 2 osciladores con 10 formas de onda: sierra, cuadrada, triángulo, seno, pulso 25 % y 10 %, órgano, vocal, hueca y brillante.
- **Unísono** de hasta 9 voces con desafinación y apertura estéreo, al estilo *supersaw*.
- **FM** (el oscilador 2 modula al 1) para pianos eléctricos y campanas.
- Sub-oscilador y generador de ruido.
- Filtro pasa bajos, pasa altos, pasa banda o rechaza banda, de 12 o 24 dB/oct, con resonancia, seguimiento de tecla y sensibilidad a la velocidad.
- Una envolvente ADSR para el filtro y otra para el volumen.
- LFO hacia el tono, el filtro, el volumen y el paneo. La rueda de modulación se puede mandar a vibrato, wah o trémolo.
- Modos polifónico (24 voces), mono y legato, con glide y rango de pitch bend configurable.
- Efectos en cada pista: distorsión, ecualizador, coro estéreo, eco *ping-pong* sincronizado al tempo y reverb.
- 19 sonidos de fábrica y el botón 🎲 **Sorprendeme**, que arma uno al azar. Podés guardar tus sonidos y exportarlos o importarlos.

## Tocar
- **Entrada MIDI** desde cualquier dispositivo, con filtro de canal y transposición.
- **Curva de velocidad** lineal, suave, dura o fija, para que un teclado simple responda mejor.
- **MIDI Learn**: activalo, hacé clic en una perilla y mové un control físico de tu teclado.
- Controles reconocidos de entrada:
  - CC1 rueda de modulación
  - CC64 pedal de sustain
  - CC7 volumen
  - CC74 corte del filtro
  - CC71 resonancia
  - CC73 y CC72 ataque y relajación
  - CC91 reverb
  - *Pitch bend*
  - *Aftertouch*, que funciona como rueda de modulación
  - *Program change*, que elige el instrumento General MIDI
- **Arpegiador** con 6 modos (arriba, abajo, arriba-abajo, como se tocó, al azar y acorde), 1 a 4 octavas, ritmos de 1/4 a 1/32 con tresillos, gate, swing y retención (*latch*).
- **Acordes con una tecla**: mayor, menor, 7, maj7, m7, sus4, power, add9 y otros.
- **Bloqueo de escala**: mayor, menor, pentatónicas, blues, dórica y frigia dominante. Las notas que se salen de la escala se corrigen solas.
- Teclado en pantalla de 5 octavas: cuanto más abajo tocás la tecla, más fuerte suena.
- Teclado de la compu: `A W S E D F T G Y H U J K O L P`
  - `Z`/`X` cambian de octava.
  - `C`/`V` cambian la velocidad.

## Grabar en MIDI
- Hasta 16 pistas, cada una con su propio sonido. También podés mandar una pista a un sintetizador MIDI externo.
- Metrónomo, cuenta previa de 1 o 2 compases, bucle, sobregrabación o reemplazo, y cuantización al grabar.
- Se graban las notas con su velocidad, el pedal de sustain, la rueda de modulación y el pitch bend.
- **Piano roll** con estos atajos:
  - Doble clic: crear o borrar una nota.
  - Arrastrar: mover notas.
  - Arrastrar el borde derecho: cambiar el largo.
  - Alt + arrastrar: cambiar la velocidad.
  - Arrastrar en un lugar vacío: seleccionar con una caja.
  - Flechas: mover o transponer (Mayús transpone por octava).
  - Ctrl+C, Ctrl+X y Ctrl+V: copiar, cortar y pegar.
  - Ctrl+D: duplicar.
  - Ctrl+A: seleccionar todo.
  - Supr: borrar.
  - Ctrl+rueda: zoom.
  - Mayús + arrastrar en la regla: definir el bucle.
- Cuantización con grilla de 1/4 a 1/32, tresillos incluidos, y fuerza regulable.
- Ctrl+Z deshace y Ctrl+Y rehace.
- **Exportar .mid** multipista (formato 1, con el tempo incluido) para abrir en cualquier DAW. También **abre archivos .mid**.
- Proyecto completo: se guarda solo en el navegador y también se puede descargar o abrir como archivo `.json`.
- **Grabar audio** de lo que suena, en formato .webm u .ogg según el navegador.

## Atajos
| Tecla | Acción |
|---|---|
| Espacio | Reproducir / parar |
| R | Grabar |
| Inicio | Volver al principio |
| Z / X | Octava del teclado de la compu |
| C / V | Velocidad del teclado de la compu |
| Ctrl+Z / Ctrl+Y | Deshacer / rehacer |

## Archivos
```
index.html      interfaz
css/estilo.css  estilos
js/motor.js     motor de sonido (Web Audio)
js/smf.js       lectura y escritura de archivos MIDI
js/app.js       MIDI, secuenciador, piano roll, arpegiador
```
Para probarlo en tu compu, abrí un servidor en la carpeta (por ejemplo `python3 -m http.server`) y entrá a `http://localhost:8000`.
